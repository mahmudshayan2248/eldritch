// Phase 13: passive health inspection and process-boundary recovery proofs.
// Purely local, disposable data; no deployment, cron, remote workers or auto-sweep.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { birth } from "./runtime.mjs";
import {
  provisionWorker, heartbeatWorker, submitJob, claimJob, finishJob,
  listJobs, listWorkers, meshStatus,
} from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { inspectMeshHealth } from "./mesh-health.mjs";
import { serve } from "./cli.mjs";

const T = 1_700_000_000_000;
const PROFILE = { type: "numeric_profile", samples: [4, 8, 12, 16] };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase13-health-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}

function child(dir, script, extras = {}) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PHASE13_DATA: dir, ...extras },
    timeout: 12000,
  });
}

test("uninitialized path refuses to present a healthy mesh without writing identity", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase13-absent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => inspectMeshHealth(dir, T), /identity missing/);
  assert.equal(existsSync(join(dir, "identity.json")), false);
  const run = spawnSync(process.execPath, ["host/cli.mjs", "mesh", "health"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ELDRITCH_NATIVE_DATA: dir },
    timeout: 12000,
  });
  assert.notEqual(run.status, 0);
  assert.equal(existsSync(join(dir, "identity.json")), false);
});

test("healthy idle mesh inspection is deterministic, read-only and does not expose tokens", t => {
  const dir = fixture(t);
  const issued = provisionWorker(dir, "healthy-worker", T);
  heartbeatWorker(dir, "healthy-worker", T + 100);
  const ledgerPath = join(dir, "mesh-state.json");
  const originalLedger = readFileSync(ledgerPath, "utf8");
  const originalIdentity = readFileSync(join(dir, "identity.json"), "utf8");
  const report = inspectMeshHealth(dir, T + 200);
  assert.equal(report.condition, "healthy");
  assert.equal(report.readOnly, true);
  assert.equal(report.recoveryPerformed, false);
  assert.equal(report.workerTotals.online, 1);
  assert.equal(report.queue.expiredLeases, 0);
  assert.deepEqual(report.findings, []);
  assert.equal(JSON.stringify(report).includes(issued.token), false);
  assert.equal(readFileSync(ledgerPath, "utf8"), originalLedger);
  assert.equal(readFileSync(join(dir, "identity.json"), "utf8"), originalIdentity);
  assert.deepEqual(inspectMeshHealth(dir, T + 200), report);
});

test("offline worker with a waiting job is degraded; inspection never sweeps or claims it", t => {
  const dir = fixture(t);
  provisionWorker(dir, "offline-worker", T);
  heartbeatWorker(dir, "offline-worker", T);
  submitJob(dir, PROFILE, "phase13:offline", T + 100);
  const before = readFileSync(join(dir, "mesh-state.json"), "utf8");
  const report = inspectMeshHealth(dir, T + 100_000);
  assert.equal(report.condition, "degraded");
  assert.equal(report.workerTotals.offline, 1);
  assert.equal(report.queue.pending, 1);
  assert.equal(report.queue.ready, 1);
  assert.ok(report.findings.some(f => f.code === "ready-queue-without-online-worker"));
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), before);
  assert.equal(listJobs(dir)[0].attempts, 0);
});

test("expired lease is critical; emergency stop produces stopped, passive inspection", t => {
  const dir = fixture(t);
  provisionWorker(dir, "expiry-worker", T);
  submitJob(dir, PROFILE, "phase13:expiring", T);
  const claimed = claimJob(dir, "expiry-worker", T + 1).job;
  const when = claimed.expiresAt + 95_000;
  const before = readFileSync(join(dir, "mesh-state.json"), "utf8");
  const active = inspectMeshHealth(dir, when);
  assert.equal(active.condition, "critical");
  assert.equal(active.queue.expiredLeases, 1);
  assert.equal(active.queue.leasesWithUnavailableOwner, 1);
  assert.equal(active.recovery.expiredLeaseSweepPossible, true);
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), before);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  const stopped = inspectMeshHealth(dir, when);
  assert.equal(stopped.condition, "stopped");
  assert.equal(stopped.recovery.expiredLeaseSweepPossible, false);
  assert.equal(stopped.recovery.automaticRecoveryExecuted, false);
  assert.equal(stopped.queue.leased, 1);
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), before);
});

test("fresh coordinator process resumes persisted claim then commits one fenced completion", t => {
  const dir = fixture(t);
  provisionWorker(dir, "restart-worker", T);
  const created = submitJob(dir, PROFILE, "phase13:restart", T + 1);
  const first = claimJob(dir, "restart-worker", T + 2).job;
  const script = [
    'import { claimJob, finishJob, meshStatus } from "./mesh-state.mjs";',
    'import { executeWork } from "./mesh-work.mjs";',
    'import { inspectMeshHealth } from "./mesh-health.mjs";',
    'const dir = process.env.PHASE13_DATA;',
    'const now = Number(process.env.PHASE13_CLOCK);',
    'const claim = claimJob(dir, "restart-worker", now).job;',
    'const completion = finishJob(dir, "restart-worker",',
    '  claim.id, claim.leaseId, claim.fence, executeWork(claim.spec), now + 1);',
    'console.log(JSON.stringify({ claim, completion, status: meshStatus(dir, now + 1),',
    '  health: inspectMeshHealth(dir, now + 1) }));',
  ].join("\n");
  const restarted = child(dir, script, { PHASE13_CLOCK: String(T + 3) });
  assert.equal(restarted.status, 0, restarted.stderr.toString());
  const result = JSON.parse(restarted.stdout.toString());
  assert.equal(result.claim.id, created.job.id);
  assert.equal(result.claim.leaseId, first.leaseId);
  assert.equal(result.claim.fence, first.fence);
  assert.equal(result.claim.retry, true);
  assert.equal(result.completion.duplicate, false);
  assert.equal(result.status.counts.done, 1);
  assert.equal(result.health.condition, "healthy");
  assert.equal(listJobs(dir)[0].attempts, 1);
  const again = finishJob(dir, "restart-worker", first.id, first.leaseId,
    first.fence, executeWork(PROFILE), T + 5);
  assert.equal(again.duplicate, true);
  assert.equal(listWorkers(dir)[0].registeredJobs, 1);
  assert.equal(meshStatus(dir).counts.done, 1);
});

test("health rejects forged audit evidence rather than reporting a false green status", t => {
  const dir = fixture(t);
  provisionWorker(dir, "audit-worker", T);
  const path = join(dir, "mesh-state.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  state.audit[0].action = "forged-action";
  writeFileSync(path, JSON.stringify(state));
  assert.throws(() => inspectMeshHealth(dir, T + 5), /audit chain/i);
});

test("admin HTTP health endpoint is token-scoped and read-only", async t => {
  const dir = fixture(t);
  provisionWorker(dir, "http-health-worker", T);
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  });
  const token = "phase13-local-admin-only-" + "a".repeat(48);
  process.env.ELDRITCH_NATIVE_DATA = dir;
  process.env.ELDRITCH_NATIVE_PORT = "0";
  process.env.ELDRITCH_NATIVE_HOST = "127.0.0.1";
  process.env.ELDRITCH_NATIVE_TOKEN = token;
  delete process.env.PORT;
  const server = serve();
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = "http://127.0.0.1:" + server.address().port + "/api/v1/mesh/health";
  const unauthenticated = await fetch(url);
  assert.equal(unauthenticated.status, 401);
  const before = readFileSync(join(dir, "mesh-state.json"), "utf8");
  const authenticated = await fetch(url, {
    headers: { authorization: "Bearer " + token },
  });
  assert.equal(authenticated.status, 200);
  const body = await authenticated.json();
  assert.equal(body.data.readOnly, true);
  assert.equal(body.data.workerTotals.registered, 1);
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), before);
});
