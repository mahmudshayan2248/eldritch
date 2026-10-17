import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, backup } from "./runtime.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  provisionWorker, submitJob, claimJob, finishJob, cancelJob,
  inspectReceipt, listJobs, meshStatus, listWorkers,
  archiveTerminalJobs, inspectTerminalJobArchives,
} from "./mesh-state.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";

const ACK = "ARCHIVE_TERMINAL_MESH_JOBS";
const T = 1_700_000_000_000;
const spec = { type: "numeric_profile", samples: [1, 3, 9] };
const alternate = { type: "numeric_profile", samples: [2, 4, 8] };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-terminal-retention-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  birth(dir);
  provisionWorker(dir, "archive-worker", T);
  return dir;
}
function done(dir, key, now = T) {
  const enqueued = submitJob(dir, spec, key, now).job;
  const claim = claimJob(dir, "archive-worker", now + 1).job;
  assert.equal(claim.id, enqueued.id);
  const result = executeWork(claim.spec);
  assert.equal(finishJob(dir, "archive-worker",
    claim.id, claim.leaseId, claim.fence, result, now + 2).duplicate, false);
  return { enqueued, claim, result };
}
function pause(dir) { changeInterlock(dir, "paused", "PAUSE_ELDRITCH"); }
function resume(dir) { changeInterlock(dir, "running", "RESUME_ELDRITCH"); }

test("terminal archives preserve original deduplication, completion and receipt identity", t => {
  const dir = fixture(t);
  const item = done(dir, "archived-001");
  const cancelled = submitJob(dir, alternate, "archived-cancelled", T + 10).job;
  cancelJob(dir, cancelled.id, T + 11);
  const pending = submitJob(dir, alternate, "must-remain-pending", T + 12).job;
  pause(dir);
  assert.throws(() => archiveTerminalJobs(dir, "BAD_ACK", T + 20), /Explicit/);
  const archived = archiveTerminalJobs(dir, ACK, T + 20);
  assert.equal(archived.archived, 2);
  assert.equal(archived.active, 1);
  assert.equal(listJobs(dir).length, 1);
  assert.equal(listJobs(dir)[0].id, pending.id);
  const read = inspectTerminalJobArchives(dir);
  assert.equal(read.verified, true);
  assert.equal(read.totalArchived, 2);
  assert.deepEqual(read.archives[0].states, { done: 1, cancelled: 1 });
  assert.equal(meshStatus(dir).diagnostics.queueSlotsRemaining, 255);
  assert.equal(meshStatus(dir).diagnostics.terminalArchivedJobs, 2);
  assert.equal(inspectReceipt(dir, "archive-worker",
    item.claim.id, item.claim.leaseId, item.claim.fence, T + 21).status, "accepted");
  resume(dir);
  const repeated = submitJob(dir, spec, "archived-001", T + 22);
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.job.id, item.claim.id);
  assert.throws(() => submitJob(dir, alternate, "archived-001", T + 23), /different content/);
  assert.equal(finishJob(dir, "archive-worker",
    item.claim.id, item.claim.leaseId, item.claim.fence, item.result, T + 24).duplicate, true);
  assert.throws(() => finishJob(dir, "archive-worker",
    item.claim.id, "wrong-lease", item.claim.fence, item.result, T + 25), /Stale/);
  assert.equal(listWorkers(dir)[0].registeredJobs, 1);
  assert.equal(claimJob(dir, "archive-worker", T + 30).job.id, pending.id);
});

test("active lease prevents archive even when the application is paused", t => {
  const dir = fixture(t);
  submitJob(dir, spec, "live-lease", T);
  claimJob(dir, "archive-worker", T + 1);
  pause(dir);
  const file = join(dir, "mesh-state.json");
  const before = readFileSync(file, "utf8");
  assert.throws(() => archiveTerminalJobs(dir, ACK, T + 2), /Active leases/);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("terminal job archive enforces pause and bounded capacity without file loss", t => {
  const dir = fixture(t);
  done(dir, "first");
  const file = join(dir, "mesh-state.json");
  const before = readFileSync(file, "utf8");
  assert.throws(() => archiveTerminalJobs(dir, ACK, T + 3), /Pause/);
  assert.equal(readFileSync(file, "utf8"), before);
  pause(dir);
  for (let index = 0; index < 16; index++) {
    if (index > 0) {
      resume(dir);
      done(dir, "next-" + index, T + index * 10);
      pause(dir);
    }
    const result = archiveTerminalJobs(dir, ACK, T + 20 + index * 10);
    assert.equal(result.archived, 1);
    assert.equal(result.archives, index + 1);
  }
  const evidence = inspectTerminalJobArchives(dir);
  assert.equal(evidence.archives.length, 16);
  assert.equal(evidence.totalArchived, 16);
  const bytes = readFileSync(file, "utf8");
  assert.throws(() => archiveTerminalJobs(dir, ACK, T + 300), /capacity/);
  assert.equal(readFileSync(file, "utf8"), bytes);
});

test("corrupt archived results or forged archive anchors fail closed on reads and writes", t => {
  const dir = fixture(t);
  done(dir, "audit-proof");
  pause(dir);
  archiveTerminalJobs(dir, ACK, T + 20);
  const file = join(dir, "mesh-state.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.jobArchives[0].jobs[0].result.mean = -123;
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => inspectTerminalJobArchives(dir), /archive integrity/);
  assert.throws(() => meshStatus(dir), /archive integrity/);
  const bytes = readFileSync(file, "utf8");
  assert.throws(() => archiveTerminalJobs(dir, ACK, T + 21), /archive integrity/);
  assert.equal(readFileSync(file, "utf8"), bytes);
});

test("archived receipts, keys, and results survive verified isolated backups", t => {
  const dir = fixture(t);
  const item = done(dir, "backup-terminal");
  pause(dir);
  archiveTerminalJobs(dir, ACK, T + 20);
  const target = mkdtempSync(join(tmpdir(), "eldritch-retention-backup-"));
  t.after(() => rmSync(target, { force: true, recursive: true }));
  backup(target, dir);
  assert.equal(verifySnapshot(target).valid, true);
  assert.deepEqual(inspectTerminalJobArchives(target), inspectTerminalJobArchives(dir));
  assert.equal(inspectReceipt(target, "archive-worker",
    item.claim.id, item.claim.leaseId, item.claim.fence, T + 21).status, "accepted");
});

for (const phase of ["before", "after"]) {
  test("SIGKILL " + phase + " terminal archival commit preserves old/new complete generation", t => {
    const dir = fixture(t);
    done(dir, "terminal-crash");
    pause(dir);
    const source = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const rename = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  if (to.endsWith("/mesh-state.json") && process.env.KILL_PHASE === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  rename(from, to);',
      '  if (to.endsWith("/mesh-state.json")) process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { archiveTerminalJobs } = await import("./mesh-state.mjs");',
      'archiveTerminalJobs(process.env.TEST_DATA, "ARCHIVE_TERMINAL_MESH_JOBS", 1700000000020);',
    ].join("\n");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TEST_DATA: dir, KILL_PHASE: phase }, timeout: 10000,
    });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    const archive = inspectTerminalJobArchives(dir);
    if (phase === "before") {
      assert.equal(archive.totalArchived, 0);
      assert.equal(listJobs(dir).length, 1);
    } else {
      assert.equal(archive.totalArchived, 1);
      assert.equal(listJobs(dir).length, 0);
    }
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    if (phase === "before") {
      assert.equal(archiveTerminalJobs(dir, ACK, T + 21).archived, 1);
    }
    assert.equal(inspectTerminalJobArchives(dir).totalArchived, 1);
    resume(dir);
    assert.equal(submitJob(dir, spec, "terminal-crash", T + 30).duplicate, true);
  });
}
