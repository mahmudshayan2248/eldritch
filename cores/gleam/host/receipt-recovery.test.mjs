import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { provisionWorker, submitJob, claimJob, inspectReceipt, finishJob, sweepExpired } from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import { saveCompletion, readCompletion, resolveCompletion } from "./worker-outbox.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { serve } from "./cli.mjs";
import { once } from "node:events";
import { reconcileCompletion } from "./worker.mjs";

test("authenticated HTTP reconciliation preserves active receipts and resolves expired ones while stopped", async t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-receipt-http-"));
  const local = mkdtempSync(join(tmpdir(), "eldritch-receipt-http-worker-"));
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true }); rmSync(local, { recursive: true, force: true });
  });
  birth(dir);
  const credential = provisionWorker(dir, "worker-http");
  process.env.ELDRITCH_NATIVE_DATA = dir;
  process.env.ELDRITCH_NATIVE_HOST = "127.0.0.1";
  process.env.ELDRITCH_NATIVE_PORT = "0";
  delete process.env.PORT;
  const server = serve();
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const config = { workerId: "worker-http", token: credential.token,
    url: `http://127.0.0.1:${server.address().port}`, receiptDirectory: local,
    acknowledgement: "RESOLVE_WORKER_RECEIPT" };
  submitJob(dir, { type: "text_analysis", text: "http receipt" }, "receipt:http");
  const job = claimJob(dir, config.workerId).job;
  saveCompletion(local, config, { job, result: executeWork(job.spec) });
  await assert.rejects(reconcileCompletion({ ...config, acknowledgement: "wrong" }), /Explicit/);
  await assert.rejects(reconcileCompletion({ ...config, token: "0".repeat(64) }), /401/);
  await assert.rejects(reconcileCompletion(config), /resolvable/);
  assert.ok(readCompletion(local, config));
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  sweepExpired(dir, job.expiresAt);
  const result = await reconcileCompletion(config);
  assert.equal(result.status, "stale");
  assert.equal(readCompletion(local, config), null);
});

test("stale completion resolution survives coordinator reload, fencing and worker restart", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-receipt-coordinator-"));
  const local = mkdtempSync(join(tmpdir(), "eldritch-receipt-worker-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(local, { recursive: true, force: true }); });
  birth(dir);
  provisionWorker(dir, "worker-old");
  provisionWorker(dir, "worker-new");
  const config = { workerId: "worker-old", url: "http://127.0.0.1:1234" };
  const now = Date.now();
  submitJob(dir, { type: "text_analysis", text: "recover fenced receipt" }, "receipt:job", now);
  const job = claimJob(dir, "worker-old", now).job;
  const pending = { job, result: executeWork(job.spec) };
  saveCompletion(local, config, pending);
  const inspect = at => inspectReceipt(dir, config.workerId, job.id, job.leaseId, job.fence, at);
  assert.equal(inspect(job.expiresAt - 1).status, "active");
  assert.throws(() => resolveCompletion(local, config, pending, inspect(now)), /resolvable/);
  assert.equal(inspect(job.expiresAt).status, "stale");
  sweepExpired(dir, job.expiresAt);
  const replacement = claimJob(dir, "worker-new", job.expiresAt + 2000).job;
  assert.ok(replacement.fence > job.fence);
  assert.throws(() => finishJob(dir, "worker-old", job.id, job.leaseId, job.fence,
    pending.result, job.expiresAt + 2000), /Stale/);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { inspectReceipt } from './mesh-state.mjs';
    import { readCompletion, resolveCompletion } from './worker-outbox.mjs';
    const config = JSON.parse(process.env.TEST_CONFIG);
    const pending = readCompletion(process.env.TEST_LOCAL, config);
    const j = pending.job;
    const evidence = inspectReceipt(process.env.TEST_DATA, config.workerId, j.id, j.leaseId, j.fence);
    resolveCompletion(process.env.TEST_LOCAL, config, pending, evidence);
    console.log(evidence.status);
  `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir,
    TEST_LOCAL: local, TEST_CONFIG: JSON.stringify(config) }, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr.toString());
  assert.equal(child.stdout.toString().trim(), "stale");
  assert.equal(readCompletion(local, config), null);
  const state = JSON.parse(readFileSync(join(local, "completion-outbox.json")));
  assert.equal(state.resolutions[0].status, "stale");
  assert.match(state.resolutions[0].pendingHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(state).includes(job.leaseId), false);
});

test("accepted completion reconciliation is read-only and does not increment twice", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-receipt-accepted-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  provisionWorker(dir, "worker-ok");
  submitJob(dir, { type: "text_analysis", text: "accepted once" }, "receipt:accepted");
  const job = claimJob(dir, "worker-ok").job;
  finishJob(dir, "worker-ok", job.id, job.leaseId, job.fence, executeWork(job.spec));
  const file = join(dir, "mesh-state.json");
  const before = readFileSync(file, "utf8");
  assert.equal(inspectReceipt(dir, "worker-ok", job.id, job.leaseId, job.fence).status, "accepted");
  assert.throws(() => inspectReceipt(dir, "worker-ok", job.id, job.leaseId, job.fence + 1), /Unknown/);
  assert.equal(readFileSync(file, "utf8"), before);
});
