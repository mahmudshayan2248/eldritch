// Phase 15: crash-consistent, operator-controlled recovery evidence.
// Disposable single-process and SIGKILL child fixtures only; no external hosts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth, backup } from "./runtime.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  provisionWorker, submitJob, claimJob, finishJob, listJobs,
  configureRecoverySchedule, runScheduledRecovery, recoveryScheduleStatus,
  inspectRecoveryReceipts, archiveMeshAudit,
} from "./mesh-state.mjs";

const T = 1_700_000_000_000;
const ACK = "RUN_SCHEDULED_MESH_RECOVERY";
const CONFIG = "CONFIGURE_MESH_RECOVERY_SCHEDULE";
const WORK = { type: "numeric_profile", samples: [1, 2, 8] };
const ledgerPath = dir => join(dir, "mesh-state.json");
function specimen(t, key = "standard") {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase15-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  provisionWorker(dir, "recovery-a", T);
  provisionWorker(dir, "recovery-b", T);
  submitJob(dir, WORK, "phase15:" + key, T + 1);
  const old = claimJob(dir, "recovery-a", T + 2).job;
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  configureRecoverySchedule(dir, true, 60_000, 1, CONFIG, T);
  changeInterlock(dir, "running", "RESUME_ELDRITCH");
  return { dir, old, at: old.expiresAt + 1 };
}
function command(dir, argv) {
  return spawnSync(process.execPath, ["host/cli.mjs", ...argv], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ELDRITCH_NATIVE_DATA: dir },
    timeout: 10_000,
  });
}

test("receipt references mesh audit, keeps no credential or lease secret, and survives verified snapshot", t => {
  const { dir, old, at } = specimen(t, "receipt");
  const result = runScheduledRecovery(dir, ACK, at);
  assert.equal(result.recovered, 1);
  assert.match(result.receiptHash, /^[a-f0-9]{64}$/);
  const history = inspectRecoveryReceipts(dir);
  assert.equal(history.verified, true);
  assert.equal(history.readOnly, true);
  assert.equal(history.count, 1);
  assert.equal(history.head, result.receiptHash);
  assert.equal(history.entries[0].hash, result.receiptHash);
  const state = JSON.parse(readFileSync(ledgerPath(dir), "utf8"));
  assert.ok(state.audit.some(row => row.action === "scheduled-recovery-tick" &&
    row.details.receiptHash === result.receiptHash));
  assert.equal(JSON.stringify(history).includes(old.leaseId), false);
  assert.equal(JSON.stringify(history).includes("tokenHash"), false);
  assert.equal(recoveryScheduleStatus(dir).recovered, 1);
  const target = mkdtempSync(join(tmpdir(), "eldritch-phase15-snapshot-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  backup(target, dir);
  assert.equal(verifySnapshot(target).valid, true);
  assert.equal(inspectRecoveryReceipts(target).head, result.receiptHash);
});

test("recovery receipt checksum and mesh audit binding both reject forgery", t => {
  const { dir, at } = specimen(t, "tamper");
  runScheduledRecovery(dir, ACK, at);
  const file = ledgerPath(dir);
  const original = readFileSync(file, "utf8");
  const state = JSON.parse(original);
  state.recoveryReceipts[0].recovered = 0;
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => inspectRecoveryReceipts(dir), /receipt chain integrity/i);
  writeFileSync(file, original);
  const unlinked = JSON.parse(original);
  unlinked.recoveryReceipts[0].hash = "0".repeat(64);
  writeFileSync(file, JSON.stringify(unlinked));
  assert.throws(() => inspectRecoveryReceipts(dir), /receipt chain integrity/i);
  writeFileSync(file, original);
  const noHistory = JSON.parse(original);
  delete noHistory.recoveryReceipts;
  writeFileSync(file, JSON.stringify(noHistory));
  assert.throws(() => inspectRecoveryReceipts(dir), /receipt history missing/);
  writeFileSync(file, original);
  assert.equal(inspectRecoveryReceipts(dir).verified, true);
});

for (const stage of ["before", "after"]) {
  test("SIGKILL " + stage + " mesh ledger rename has an all-or-nothing recovery effect", t => {
    const { dir, old, at } = specimen(t, "crash-" + stage);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const original = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  if (String(to).endsWith("/mesh-state.json") && process.env.CRASH_STAGE === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  original(from, to);',
      '  if (String(to).endsWith("/mesh-state.json") && process.env.CRASH_STAGE === "after")',
      '    process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { runScheduledRecovery } = await import("./mesh-state.mjs");',
      'runScheduledRecovery(process.env.TEST_DATA, "RUN_SCHEDULED_MESH_RECOVERY",',
      '  Number(process.env.TEST_TIME));',
    ].join("\n");
    const child = spawnSync(process.execPath,
      ["--input-type=module", "-e", script], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, TEST_DATA: dir,
          TEST_TIME: String(at), CRASH_STAGE: stage },
        timeout: 15_000,
      });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    const expected = stage === "before" ? 0 : 1;
    const receipts = inspectRecoveryReceipts(dir);
    assert.equal(receipts.count, expected);
    assert.equal(listJobs(dir)[0].state, expected ? "pending" : "leased");
    assert.equal(recoveryScheduleStatus(dir).runs, expected);
    const staleLock = new Date(Date.now() - 31_000);
    utimesSync(join(dir, "runtime.lock"), staleLock, staleLock);
    // A fresh process/reinvocation must not double-credit an already
    // committed tick, regardless of which side of rename was interrupted.
    const replay = runScheduledRecovery(dir, ACK, at);
    if (stage === "before") {
      assert.equal(replay.recovered, 1);
      assert.equal(replay.skipped, false);
    } else {
      assert.equal(replay.skipped, true);
      assert.equal(replay.reason, "cooldown");
    }
    assert.equal(inspectRecoveryReceipts(dir).count, 1);
    assert.equal(recoveryScheduleStatus(dir).recovered, 1);
    assert.throws(() => finishJob(dir, "recovery-a", old.id,
      old.leaseId, old.fence, executeWork(WORK), at + 1), /Stale/);
  });
}

test("post-recovery failover is explicitly worker-claimed under a new fence", t => {
  const { dir, old, at } = specimen(t, "handoff");
  runScheduledRecovery(dir, ACK, at);
  assert.equal(listJobs(dir)[0].state, "pending");
  const pending = listJobs(dir)[0];
  assert.equal(claimJob(dir, "recovery-b", pending.readyAt - 1).job, null);
  const replacement = claimJob(dir, "recovery-b", pending.readyAt).job;
  assert.ok(replacement.fence > old.fence);
  assert.notEqual(replacement.leaseId, old.leaseId);
  assert.equal(finishJob(dir, "recovery-b", replacement.id,
    replacement.leaseId, replacement.fence,
    executeWork(replacement.spec), pending.readyAt + 1).duplicate, false);
  assert.equal(listJobs(dir)[0].state, "done");
  assert.throws(() => finishJob(dir, "recovery-a", old.id, old.leaseId,
    old.fence, executeWork(WORK), pending.readyAt + 2), /Stale/);
  assert.equal(inspectRecoveryReceipts(dir).count, 1);
});

test("recovery receipts stay inspectable after archiving the mesh audit", t => {
  const { dir, at } = specimen(t, "archive");
  runScheduledRecovery(dir, ACK, at);
  const proof = inspectRecoveryReceipts(dir).head;
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  // Mesh archival requires no live leases and a stopped coordinator.
  const archived = archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT", at + 1);
  assert.ok(archived.archived > 0);
  assert.equal(inspectRecoveryReceipts(dir).head, proof);
});

test("read-only CLI receipt listing cannot mutate the coordinator", t => {
  const { dir, at } = specimen(t, "cli");
  runScheduledRecovery(dir, ACK, at);
  const before = readFileSync(ledgerPath(dir), "utf8");
  const out = command(dir, ["mesh", "recovery", "receipts", "5"]);
  assert.equal(out.status, 0, out.stderr.toString());
  const result = JSON.parse(out.stdout.toString());
  assert.equal(result.count, 1);
  assert.equal(result.entries.length, 1);
  assert.equal(readFileSync(ledgerPath(dir), "utf8"), before);
});

test("successful no-op recovery ticks still get an auditable receipt, cooldown skips do not", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase15-empty-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  configureRecoverySchedule(dir, true, 60_000, 1, CONFIG, T);
  changeInterlock(dir, "running", "RESUME_ELDRITCH");
  const first = runScheduledRecovery(dir, ACK, T + 5);
  assert.equal(first.recovered, 0);
  assert.match(first.receiptHash, /^[a-f0-9]{64}$/);
  assert.equal(runScheduledRecovery(dir, ACK, T + 6).skipped, true);
  assert.equal(inspectRecoveryReceipts(dir).count, 1);
});
