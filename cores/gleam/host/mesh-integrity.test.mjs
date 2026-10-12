import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth } from "./runtime.mjs";
import { provisionWorker, submitJob, claimJob, finishJob, meshStatus } from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";

test("persisted lease corruption is diagnosed before another mutation", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-integrity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  provisionWorker(dir, "worker-one");
  submitJob(dir, { type: "text_analysis", text: "verified work" });
  const job = claimJob(dir, "worker-one").job;
  const path = join(dir, "mesh-state.json");
  const good = readFileSync(path, "utf8");
  for (const change of [
    state => { state.jobs[0].lease = null; },
    state => { state.jobs[0].lease.fence++; },
    state => { state.jobs[0].specFingerprint = "forged"; },
    state => { state.jobs[0].lease.workerId = "unknown"; },
    state => { state.jobs[0].lease.expiresAt = 0; },
  ]) {
    const state = JSON.parse(good);
    change(state);
    writeFileSync(path, JSON.stringify(state));
    assert.throws(() => meshStatus(dir), /mesh|Mesh/);
    const before = readFileSync(path, "utf8");
    assert.throws(() => claimJob(dir, "worker-one"), /mesh|Mesh/);
    assert.equal(readFileSync(path, "utf8"), before);
  }
  writeFileSync(path, good);
  finishJob(dir, "worker-one", job.id, job.leaseId, job.fence, executeWork(job.spec));
  const done = JSON.parse(readFileSync(path, "utf8"));
  done.jobs[0].receipt.fence++;
  writeFileSync(path, JSON.stringify(done));
  assert.throws(() => meshStatus(dir), /receipt/);
});

test("a bound identity refuses to recreate a lost ledger and preserves identity", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-missing-mesh-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = birth(dir).id;
  assert.equal(meshStatus(dir).workersTotal, 0);
  provisionWorker(dir, "worker-one");
  const identity = readFileSync(join(dir, "identity.json"), "utf8");
  assert.equal(JSON.parse(identity).meshRequired, true);
  const path = join(dir, "mesh-state.json");
  const saved = readFileSync(path, "utf8");
  unlinkSync(path);
  assert.throws(() => meshStatus(dir), /Required mesh ledger missing/);
  assert.throws(() => provisionWorker(dir, "worker-two"), /Required mesh ledger missing/);
  assert.equal(readFileSync(join(dir, "identity.json"), "utf8"), identity);
  writeFileSync(path, saved);
  assert.equal(meshStatus(dir).workersTotal, 1);
  assert.equal(birth(dir).id, original);
  writeFileSync(path, "corrupt");
  assert.throws(() => meshStatus(dir), /corrupt/);
});
