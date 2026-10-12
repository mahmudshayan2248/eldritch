import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth, status, tick, recordSignal, backup } from "./runtime.mjs";
import {
  interlockStatus, readInterlock, interlockAudit, changeInterlock,
} from "./resilience-state.mjs";
import { engageInterlock, resumeInterlock } from "./resilience-actions.mjs";
import { doctor, hostingPreflight } from "./resilience-doctor.mjs";
import { metricsStatus, recordCycle } from "./operational-metrics.mjs";
import {
  provisionWorker, submitJob, claimJob, finishJob, listJobs,
} from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import { registerSource, setSourceEnabled } from "./perception.mjs";
import { cycle } from "./cycle.mjs";
import { memoryStats } from "./memory.mjs";
import { installRules, schedule, execute } from "./behavior-runtime.mjs";
import { classifyIntelligence } from "./intelligence-control.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { preparePersistence, verifyPersistence } from "./deployment-persistence.mjs";
import { createReleaseManifest } from "./release-manifest.mjs";

const T = 1_800_000_000_000;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-resilience-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}

test("identity binds durable safety interlock and requires explicit acknowledgements", t => {
  const dir = fixture(t);
  const original = birth(dir);
  assert.equal(original.resilienceRequired, true);
  assert.equal(interlockStatus(dir).mode, "running");
  assert.throws(() => engageInterlock(dir, "paused", "yes"), /PAUSE_ELDRITCH/);
  const paused = engageInterlock(dir, "paused", "PAUSE_ELDRITCH", "maintenance", T);
  assert.equal(paused.state.mode, "paused");
  assert.equal(interlockStatus(dir).workAllowed, false);
  assert.equal(readInterlock(dir).reason, "maintenance");
  assert.throws(() => tick(dir, T + 1000), /paused/i);
  assert.throws(() => recordSignal("heartbeat", 1, { directory: dir }), /paused/i);
  assert.equal(status(dir).identity, original.id);
  assert.throws(() => resumeInterlock(dir, "resume", T + 2000), /RESUME_ELDRITCH/);
  const resumed = resumeInterlock(dir, "RESUME_ELDRITCH", T + 2000);
  assert.equal(resumed.state.mode, "running");
  assert.equal(resumed.diagnosticsPassed, true);
  assert.equal(tick(dir, T + 2001).due, true);
  assert.deepEqual(interlockAudit(dir).map(row => row.to), ["paused", "running"]);
  assert.equal(birth(dir).id, original.id);
});

test("emergency stops work, revokes leases and rejects stale worker completions", t => {
  const dir = fixture(t);
  provisionWorker(dir, "mac-mini", T);
  provisionWorker(dir, "host-local", T);
  submitJob(dir, {
    type: "numeric_profile", samples: [1, 2, 4],
  }, "resilience:job", T);
  const first = claimJob(dir, "mac-mini", T + 1).job;
  const emergency = engageInterlock(
    dir, "emergency", "EMERGENCY_STOP_ELDRITCH", "operator-emergency", T + 2,
  );
  assert.equal(emergency.revocation.revoked, 1);
  assert.equal(listJobs(dir)[0].state, "pending");
  assert.ok(listJobs(dir)[0].fence > first.fence);
  assert.throws(() => claimJob(dir, "host-local", T + 9000), /emergency/);
  assert.throws(() => finishJob(dir, "mac-mini", first.id,
    first.leaseId, first.fence, executeWork(first.spec), T + 10), /emergency/);
  assert.throws(() => submitJob(dir, {
    type: "text_analysis", text: "No new work",
  }, "resilience:blocked", T + 3), /emergency/);
  const restore = resumeInterlock(dir, "RESUME_ELDRITCH", T + 4);
  assert.equal(restore.state.mode, "running");
  assert.throws(() => finishJob(dir, "mac-mini", first.id, first.leaseId,
    first.fence, executeWork(first.spec), T + 5000), /Stale/);
  const reclaimed = claimJob(dir, "host-local", T + 5000).job;
  assert.ok(reclaimed);
  assert.ok(reclaimed.fence > first.fence);
  assert.equal(finishJob(dir, "host-local", reclaimed.id,
    reclaimed.leaseId, reclaimed.fence,
    executeWork(reclaimed.spec), T + 5001).job.state, "done");
});

test("pause blocks in-flight perception response from writing new observations", async t => {
  const dir = fixture(t);
  const source = registerSource(
    dir, "Research", "https://example.org/feed.json", "jsonfeed", 300_000,
  );
  setSourceEnabled(dir, source.id, true);
  await assert.rejects(() => cycle({
    directory: dir,
    now: Date.now() + 2000,
    fetcher: async () => {
      engageInterlock(dir, "paused", "PAUSE_ELDRITCH");
      return { modified: true, text: JSON.stringify({
        version: "https://jsonfeed.org/version/1.1",
        items: [{ id: "one", title: "Science experiment", summary: "Cells" }],
      }) };
    },
  }), /paused/);
  assert.equal(memoryStats(dir).observations, 0);
  assert.equal(interlockStatus(dir).mode, "paused");
  resumeInterlock(dir, "RESUME_ELDRITCH");
});

test("task rules, planning and local inference cannot bypass a stop", async t => {
  const dir = fixture(t);
  installRules(dir, [{
    id: "observe", on: "discovery", action: "observe", priority: 50,
    cost: 2, dependsOn: [], approval: false,
  }]);
  recordSignal("discovery", 1, { directory: dir });
  const planned = schedule(dir);
  assert.equal(planned.created, 1);
  engageInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => schedule(dir), /emergency/);
  assert.throws(() => execute(dir, 10), /emergency/);
  assert.throws(() => installRules(dir, []), /emergency/);
  let requests = 0;
  const classified = await classifyIntelligence("Unfamiliar prose", {
    directory: dir,
    fetchImpl: async () => { requests++; throw Error("Unexpected request"); },
  });
  assert.equal(classified.modelInvoked, false);
  assert.equal(classified.reason, "operator-interlock");
  assert.equal(requests, 0);
});

test("missing or tampered interlock never silently starts an existing identity", t => {
  const dir = fixture(t);
  engageInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  const path = join(dir, "resilience-state.json");
  const saved = readFileSync(path, "utf8");
  unlinkSync(path);
  assert.throws(() => readInterlock(dir), /Required safety interlock missing/);
  assert.throws(() => birth(dir), /safety interlock/);
  writeFileSync(path, saved);
  assert.equal(interlockStatus(dir).mode, "emergency");
  const tampered = JSON.parse(saved);
  tampered.audit[0].reason = "forged";
  writeFileSync(path, JSON.stringify(tampered));
  assert.throws(() => readInterlock(dir), /audit chain/);
  const health = doctor(dir);
  assert.equal(health.ok, false);
  assert.equal(health.readyForWork, false);
});

test("doctor and operator-attested Hostinger preflight fail closed by default", t => {
  const dir = fixture(t);
  const inspected = doctor(dir);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.mode, "running");
  assert.equal(inspected.readyForWork, true);
  const normal = hostingPreflight(dir, {});
  assert.equal(normal.passed, false);
  assert.equal(normal.actualRemoteDeploymentVerified, false);
  assert.equal(normal.attestationOnly, true);
  const release = mkdtempSync(join(tmpdir(), "eldritch-preflight-release-"));
  t.after(() => rmSync(release, { recursive: true, force: true }));
  mkdirSync(join(release, "host"), { recursive: true });
  mkdirSync(join(release, "build", "dev", "javascript", "eldritch_native"),
    { recursive: true });
  writeFileSync(join(release, "package.json"), '{"version":"0.8.0"}');
  writeFileSync(join(release, "host", "cli.mjs"), "export const test = true;");
  writeFileSync(join(release, "host", "worker.mjs"), "export const test = true;");
  writeFileSync(join(release, "build", "dev", "javascript",
    "eldritch_native", "eldritch_native.mjs"), "export const test = true;");
  createReleaseManifest(release);
  const localNow = Date.now();
  preparePersistence(dir, { now: localNow, pid: 999_001 });
  verifyPersistence(dir, { now: localNow + 1, pid: 999_002 });
  const env = {
    ELDRITCH_NATIVE_DATA: dir,
    ELDRITCH_RELEASE_ROOT: release,
    ELDRITCH_NATIVE_TOKEN: "f".repeat(64),
    ELDRITCH_NATIVE_WEB_MODE: "1",
    ELDRITCH_NATIVE_HOST: "0.0.0.0",
    ELDRITCH_HOSTING_PERSISTENCE_VERIFIED: "1",
    ELDRITCH_HOSTING_TLS_VERIFIED: "1",
    ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED: "1",
    ELDRITCH_HOSTING_CRON_VERIFIED: "1",
  };
  const attested = hostingPreflight(dir, env, { runningReleaseRoot: release });
  assert.equal(attested.passed, true);
  assert.equal(attested.actualRemoteDeploymentVerified, false);
  assert.ok(!JSON.stringify(attested).includes(env.ELDRITCH_NATIVE_TOKEN));
  assert.equal(hostingPreflight(dir, {
    ...env, ELDRITCH_NATIVE_DATA: "/var/www/public_html/eldritch",
  }, { runningReleaseRoot: release }).passed, false);
  assert.equal(hostingPreflight(dir, {
    ...env, ELDRITCH_HOSTING_TLS_VERIFIED: "0",
  }, { runningReleaseRoot: release }).passed, false);
});

test("bounded privacy-preserving cycle metrics survive restarts and verified backups", t => {
  const dir = fixture(t);
  assert.equal(metricsStatus(dir).cycles, 0);
  recordCycle(dir, {
    ok: true, sources: 2, planned: 3, executed: 1, durationMs: 35, at: T,
  });
  recordCycle(dir, { ok: false, durationMs: 44, at: T + 1000 });
  assert.deepEqual({
    cycles: metricsStatus(dir).cycles,
    successes: metricsStatus(dir).successes,
    failures: metricsStatus(dir).failures,
  }, { cycles: 2, successes: 1, failures: 1 });
  assert.equal(metricsStatus(dir).observedSources, 2);
  assert.throws(() => recordCycle(dir, {
    ok: true, sources: 1000, durationMs: 1, at: T,
  }), /bounded/);
  assert.equal(doctor(dir).ok, true);
  const target = mkdtempSync(join(tmpdir(), "eldritch-resilience-backup-"));
  t.after(() => rmSync(target, { force: true, recursive: true }));
  const snapshot = backup(target, dir);
  assert.ok(existsSync(join(target, "resilience-state.json")));
  assert.ok(existsSync(join(target, "operational-metrics.json")));
  assert.equal(verifySnapshot(target).rootHash, snapshot.integrity.rootHash);
  assert.equal(metricsStatus(target).failures, 1);
});


test("the final safety-audit slot is reserved for emergency stopping", t => {
  const dir = fixture(t);
  for (let i = 0; i < 127; i++) {
    const paused = i % 2 === 0;
    changeInterlock(
      dir, paused ? "paused" : "running",
      paused ? "PAUSE_ELDRITCH" : "RESUME_ELDRITCH",
      "capacity-test", T + i,
    );
  }
  assert.equal(interlockStatus(dir).revision, 127);
  assert.equal(interlockStatus(dir).mode, "paused");
  assert.throws(() =>
    changeInterlock(dir, "running", "RESUME_ELDRITCH", "no-audit-space", T + 128),
  /capacity reserved/);
  assert.equal(changeInterlock(dir, "emergency",
    "EMERGENCY_STOP_ELDRITCH", "last-resort", T + 129).mode, "emergency");
  assert.equal(interlockStatus(dir).revision, 128);
  assert.equal(interlockAudit(dir).at(-1).to, "emergency");
  assert.throws(() =>
    changeInterlock(dir, "running", "RESUME_ELDRITCH", "needs-archive", T + 130),
  /capacity reserved/);
});
