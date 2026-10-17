import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { birth, recordSignal, replay, status, backup } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  archiveJournal, inspectJournalCheckpoints, planJournalCompaction,
} from "./journal-checkpoints.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { restoreDrill } from "./restore-drill.mjs";

const ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const hash = x => createHash("sha256").update(x).digest("hex");
function fixture(t, events = 8) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-onepass-scan-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  birth(dir);
  for (let i = 0; i < events; i++) {
    recordSignal(i % 2 === 0 ? "heartbeat" : "discovery", i % 3,
      { directory: dir, key: "scan-test:" + i });
  }
  return dir;
}
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");

test("one-pass checkpoint verification preserves typed state and accurate archive pressure", t => {
  const dir = fixture(t, 17);
  const before = readJournal(dir);
  const beforeReplay = replay(dir);
  const beforeStatus = status(dir);
  pause(dir);
  const original = inspectJournalCheckpoints(dir);
  assert.equal(original.replayTransitionsVerified, 17);
  assert.equal(original.archiveBytes, 0);
  for (let segment = 0; segment < 16; segment++) {
    assert.equal(archiveJournal(dir, ACK, 1).archived, 1);
  }
  const report = inspectJournalCheckpoints(dir);
  const plan = planJournalCompaction(dir, 1);
  assert.equal(report.segments.length, 16);
  assert.equal(report.replayTransitionsVerified, 17);
  assert.equal(report.archiveSlotsRemaining, 0);
  assert.equal(report.archiveByteCapacity, 16 * 1024 * 1024);
  assert.equal(report.archiveBytes,
    statSync(join(dir, "chronicle-archive.json")).size);
  assert.equal(plan.replayTransitionsVerified, 17);
  assert.equal(plan.capacityReached, true);
  assert.equal(plan.wouldArchive, 0);
  assert.equal(plan.replayStatusHash,
    hash(JSON.stringify([beforeStatus.identity, beforeStatus.line, beforeStatus.quarantine])));
  assert.deepEqual(readJournal(dir), before);
  assert.deepEqual(replay(dir), beforeReplay);
  assert.throws(() => archiveJournal(dir, ACK, 1), /capacity/);
});

test("monotone high-water anchors remain correct after more events are appended", t => {
  const dir = fixture(t, 5);
  const original = readJournal(dir);
  pause(dir);
  archiveJournal(dir, ACK, 2);
  resume(dir);
  recordSignal("discovery", 3, { directory: dir, key: "scan-later:0" });
  recordSignal("heartbeat", 2, { directory: dir, key: "scan-later:1" });
  pause(dir);
  archiveJournal(dir, ACK, 2);
  const history = readJournal(dir);
  assert.equal(history.length, 7);
  assert.deepEqual(history.slice(0, original.length), original);
  const state = JSON.parse(readFileSync(join(dir, "chronicle-archive.json"), "utf8"));
  assert.deepEqual(state.segments.map(s => s.replayAnchor.count), [5, 7]);
  assert.equal(inspectJournalCheckpoints(dir).replayTransitionsVerified, 7);
  const snap = mkdtempSync(join(tmpdir(), "eldritch-onepass-snapshot-"));
  t.after(() => rmSync(snap, { recursive: true, force: true }));
  backup(snap, dir);
  assert.equal(verifySnapshot(snap).valid, true);
  assert.equal(restoreDrill(snap, { liveDirectory: dir }).passed, true);
  assert.deepEqual(readJournal(snap), history);
});

test("out-of-order high-water anchors fail closed even if their chain hashes are recalculated", t => {
  const dir = fixture(t, 5);
  pause(dir);
  archiveJournal(dir, ACK, 1);
  resume(dir);
  recordSignal("discovery", 3, { directory: dir, key: "later-work" });
  pause(dir);
  archiveJournal(dir, ACK, 1);
  const archiveFile = join(dir, "chronicle-archive.json");
  const doc = JSON.parse(readFileSync(archiveFile, "utf8"));
  assert.deepEqual(doc.segments.map(s => s.replayAnchor.count), [5, 6]);
  doc.segments[1].replayAnchor.count = doc.segments[1].end; // 2 < 5
  const { digest, ...body } = doc.segments[1];
  doc.segments[1].digest = hash(JSON.stringify(body));
  doc.head = doc.segments[1].digest;
  writeFileSync(archiveFile, JSON.stringify(doc));
  assert.throws(() => readJournal(dir), /retained-tail replay anchor invalid/);
  assert.throws(() => inspectJournalCheckpoints(dir), /retained-tail replay anchor invalid/);
});

test("read-only compaction planning and inspection never mutate archive or hot journal", t => {
  const dir = fixture(t, 6);
  pause(dir);
  archiveJournal(dir, ACK, 3);
  const hotPath = join(dir, "chronicle.jsonl");
  const archivePath = join(dir, "chronicle-archive.json");
  const hotBefore = readFileSync(hotPath, "utf8");
  const archiveBefore = readFileSync(archivePath, "utf8");
  for (let i = 0; i < 4; i++) {
    assert.equal(planJournalCompaction(dir, 2).wouldArchive, 2);
    assert.equal(inspectJournalCheckpoints(dir).typedReplayEquivalent, true);
  }
  assert.equal(readFileSync(hotPath, "utf8"), hotBefore);
  assert.equal(readFileSync(archivePath, "utf8"), archiveBefore);
});
