import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { birth, recordSignal, backup, replay } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { installRules, tasks } from "./behavior-runtime.mjs";
import {
  dispatchBehaviorEvent, replaySubscriptionDeadLetter, subscriptionStatus,
} from "./event-subscriptions.mjs";
import {
  provisionWorker, submitJob, claimJob, finishJob, inspectReceipt,
  archiveTerminalJobs, inspectTerminalJobArchives, meshStatus,
} from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  archiveJournal, inspectJournalCheckpoints,
} from "./journal-checkpoints.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { restoreDrill } from "./restore-drill.mjs";

const J_ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const M_ACK = "ARCHIVE_TERMINAL_MESH_JOBS";
const R_ACK = "REPLAY_BEHAVIOR_DEAD_LETTER";
const RULES = [{
  id: "review-summary", on: "discovery", action: "summarize",
  priority: 10, cost: 1, dependsOn: [], approval: true,
}];

function specimen(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-cross-system-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  installRules(dir, RULES);
  recordSignal("discovery", 2, { directory: dir, key: "cross:first" });
  recordSignal("heartbeat", 1, { directory: dir, key: "cross:second" });
  return dir;
}

function deadLetter(dir) {
  writeFileSync(join(dir, "behavior-rules.json"), "null");
  assert.equal(dispatchBehaviorEvent(dir, 1000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 2000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 4000).deadLettered, true);
  assert.equal(subscriptionStatus(dir).offset, 1);
}

function completedJob(dir) {
  provisionWorker(dir, "cross-worker", 1700000000000);
  const work = { type: "numeric_profile", samples: [2, 3, 7] };
  const created = submitJob(dir, work, "integration:work:01", 1700000000010);
  const claim = claimJob(dir, "cross-worker", 1700000000011).job;
  assert.equal(claim.id, created.job.id);
  const result = executeWork(claim.spec);
  assert.equal(finishJob(dir, "cross-worker",
    claim.id, claim.leaseId, claim.fence, result, 1700000000012).duplicate, false);
  return { claim, result, work };
}

test("operator recovery, terminal-job retention and journal compaction preserve one state", t => {
  const dir = specimen(t);
  const original = readJournal(dir);
  const identity = replay(dir).id;
  deadLetter(dir);
  installRules(dir, RULES);
  const recovered = replaySubscriptionDeadLetter(dir, 1, R_ACK, 5000);
  assert.equal(recovered.recovered, true);
  assert.equal(tasks(dir).length, 1);
  assert.equal(tasks(dir)[0].state, "awaiting_approval");
  const finished = completedJob(dir);
  const before = subscriptionStatus(dir);
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  assert.equal(archiveTerminalJobs(dir, M_ACK, 1700000000020).archived, 1);
  assert.equal(archiveJournal(dir, J_ACK, 2).archived, 2);
  assert.deepEqual(readJournal(dir), original);
  assert.equal(replay(dir).id, identity);
  assert.deepEqual(subscriptionStatus(dir), before);
  assert.equal(inspectTerminalJobArchives(dir).totalArchived, 1);
  assert.equal(inspectJournalCheckpoints(dir).archivedEvents, 2);
  assert.equal(inspectReceipt(dir, "cross-worker", finished.claim.id,
    finished.claim.leaseId, finished.claim.fence, 1700000000100).status, "accepted");

  const snapshot = mkdtempSync(join(tmpdir(), "eldritch-cross-snapshot-"));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  const report = backup(snapshot, dir);
  assert.equal(verifySnapshot(snapshot).rootHash, report.integrity.rootHash);
  assert.equal(restoreDrill(snapshot, { liveDirectory: dir }).passed, true);
  assert.equal(subscriptionStatus(snapshot).deadLetters[0].recovery.status, "recovered");
  assert.equal(inspectTerminalJobArchives(snapshot).totalArchived, 1);
  assert.equal(inspectJournalCheckpoints(snapshot).typedReplayEquivalent, true);

  changeInterlock(dir, "running", "RESUME_ELDRITCH");
  assert.equal(replaySubscriptionDeadLetter(dir, 1, R_ACK, 6000).alreadyRecovered, true);
  assert.equal(submitJob(dir, finished.work, "integration:work:01", 1700000000200).duplicate, true);
  assert.equal(finishJob(dir, "cross-worker", finished.claim.id,
    finished.claim.leaseId, finished.claim.fence, finished.result,
    1700000000201).duplicate, true);
  recordSignal("heartbeat", 1, { directory: dir, key: "cross:after-archive" });
  assert.deepEqual(readJournal(dir).map(event => event.seq), [1, 2, 3]);
  assert.equal(tasks(dir).length, 1);
  assert.equal(meshStatus(dir).diagnostics.terminalArchivedJobs, 1);
});

test("archiving journal before manual dead-letter replay keeps provenance and approval", t => {
  const dir = specimen(t);
  deadLetter(dir);
  const before = subscriptionStatus(dir).deadLetters[0];
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  assert.equal(archiveJournal(dir, J_ACK, 2).archived, 2);
  assert.throws(() => replaySubscriptionDeadLetter(dir, 1, R_ACK, 5000), /paused/);
  changeInterlock(dir, "running", "RESUME_ELDRITCH");
  installRules(dir, RULES);
  assert.equal(replaySubscriptionDeadLetter(dir, 1, R_ACK, 5000).recovered, true);
  const after = subscriptionStatus(dir).deadLetters[0];
  assert.equal(after.sequence, before.sequence);
  assert.equal(after.eventHash, before.eventHash);
  assert.equal(after.reason, before.reason);
  assert.equal(after.attempts, before.attempts);
  assert.equal(after.recovery.status, "recovered");
  assert.equal(tasks(dir)[0].state, "awaiting_approval");
  assert.equal(readJournal(dir).length, 2);
});

test("cross-system records remain readable after journal archive commit interrupted by SIGKILL", t => {
  const dir = specimen(t);
  deadLetter(dir);
  installRules(dir, RULES);
  assert.equal(replaySubscriptionDeadLetter(dir, 1, R_ACK, 5000).recovered, true);
  const finished = completedJob(dir);
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  archiveTerminalJobs(dir, M_ACK, 1700000000020);
  const original = readJournal(dir);
  const script = [
    'import fs from "node:fs";',
    'import { syncBuiltinESMExports } from "node:module";',
    'const rename = fs.renameSync;',
    'fs.renameSync = (from, to) => {',
    '  if (to.endsWith("/chronicle.jsonl")) process.kill(process.pid, "SIGKILL");',
    '  return rename(from, to);',
    '};',
    'syncBuiltinESMExports();',
    'const { archiveJournal } = await import("./journal-checkpoints.mjs");',
    'archiveJournal(process.env.TEST_DATA, "ARCHIVE_ELDRITCH_JOURNAL", 1);',
  ].join("\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, TEST_DATA: dir },
    timeout: 10000,
  });
  assert.equal(child.signal, "SIGKILL", child.stderr.toString());
  assert.deepEqual(readJournal(dir), original);
  assert.equal(subscriptionStatus(dir).deadLetters[0].recovery.status, "recovered");
  assert.equal(inspectTerminalJobArchives(dir).totalArchived, 1);
  assert.equal(inspectReceipt(dir, "cross-worker", finished.claim.id,
    finished.claim.leaseId, finished.claim.fence, 1700000000100).status, "accepted");
  const old = new Date(Date.now() - 31000);
  utimesSync(join(dir, "runtime.lock"), old, old);
  assert.equal(archiveJournal(dir, J_ACK, 1).finalized, true);
  assert.equal(inspectJournalCheckpoints(dir).archivedEvents, 1);
  assert.deepEqual(readJournal(dir), original);
});

test("CLI exposes all three recovered subsystems without executing approved behavior", t => {
  const dir = specimen(t);
  deadLetter(dir);
  installRules(dir, RULES);
  replaySubscriptionDeadLetter(dir, 1, R_ACK, 5000);
  completedJob(dir);
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  archiveTerminalJobs(dir, M_ACK, 1700000000020);
  archiveJournal(dir, J_ACK, 1);

  const run = args => {
    const child = spawnSync(process.execPath, ["host/cli.mjs", ...args], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: dir }, timeout: 10000,
    });
    assert.equal(child.status, 0, child.stderr.toString());
    return JSON.parse(child.stdout.toString());
  };
  assert.equal(run(["journal", "plan", "1"]).verified, true);
  assert.equal(run(["mesh", "job-archives"]).totalArchived, 1);
  assert.equal(run(["subscriptions", "status"]).deadLetters[0].recovery.status, "recovered");
  assert.equal(tasks(dir)[0].state, "awaiting_approval");
});
