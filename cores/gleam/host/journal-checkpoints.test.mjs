import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync,
  unlinkSync, existsSync, utimesSync, symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { birth, recordSignal, status, replay, backup } from "./runtime.mjs";
import { readJournal, readIdentity } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  inspectJournalCheckpoints, planJournalCompaction, archiveJournal,
} from "./journal-checkpoints.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { restoreDrill } from "./restore-drill.mjs";
import { captureEvents, deliveryStatus } from "./event-delivery.mjs";
import { dispatchBehaviorEvent, subscriptionStatus } from "./event-subscriptions.mjs";
import { installRules, tasks } from "./behavior-runtime.mjs";

const ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const sha = x => createHash("sha256").update(x).digest("hex");
function fixture(t, count = 3) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-journal-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  for (let i = 0; i < count; i++) recordSignal(
    i % 2 ? "discovery" : "heartbeat", 1,
    { directory: dir, key: "archive-sequence:" + i });
  return dir;
}
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");

test("lossless prefix compaction preserves typed replay, absolute sequence, idempotency", t => {
  const dir = fixture(t);
  const before = readJournal(dir);
  const identity = readIdentity(dir).id;
  const line = status(dir).line;
  const raw = readFileSync(join(dir, "chronicle.jsonl"), "utf8");
  const planned = planJournalCompaction(dir, 2);
  assert.equal(planned.wouldArchive, 2);
  assert.equal(planned.readOnly, true);
  assert.equal(readFileSync(join(dir, "chronicle.jsonl"), "utf8"), raw);
  assert.throws(() => archiveJournal(dir, ACK, 2), /Pause/);
  pause(dir);
  assert.throws(() => archiveJournal(dir, "NO", 2), /Explicit/);
  const result = archiveJournal(dir, ACK, 2);
  assert.equal(result.archived, 2);
  assert.equal(result.typedReplayEquivalent, true);
  assert.equal(inspectJournalCheckpoints(dir).archivedEvents, 2);
  assert.equal(readFileSync(join(dir, "chronicle.jsonl"), "utf8").split("\n").filter(Boolean).length, 1);
  assert.deepEqual(readJournal(dir), before);
  assert.equal(status(dir).line, line);
  assert.equal(replay(dir).id, identity);
  assert.equal(readIdentity(dir).journalArchiveRequired, true);
  resume(dir);
  assert.equal(recordSignal("heartbeat", 1, {
    directory: dir, key: "archive-sequence:0",
  }).duplicate, true);
  recordSignal("heartbeat", 1, { directory: dir, key: "after-compaction" });
  assert.deepEqual(readJournal(dir).map(x => x.seq), [1, 2, 3, 4]);
  assert.equal(inspectJournalCheckpoints(dir).archivedEvents, 2);
});
