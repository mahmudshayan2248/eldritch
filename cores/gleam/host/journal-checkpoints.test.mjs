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

test("subscription offsets, consumer plans and outbox cursor survive hot-journal trim", t => {
  const dir = fixture(t, 3);
  installRules(dir, [{ id: "summ", on: "discovery", action: "summarize",
    priority: 10, cost: 1, dependsOn: [], approval: true }]);
  captureEvents(dir);
  assert.equal(dispatchBehaviorEvent(dir).acknowledged, true);
  const subscriptions = subscriptionStatus(dir);
  const deliveries = deliveryStatus(dir);
  const priorTasks = tasks(dir);
  const priorEvents = readJournal(dir);
  pause(dir);
  archiveJournal(dir, ACK, 2);
  assert.deepEqual(subscriptionStatus(dir), subscriptions);
  assert.deepEqual(deliveryStatus(dir), deliveries);
  assert.deepEqual(tasks(dir), priorTasks);
  assert.deepEqual(readJournal(dir), priorEvents);
  resume(dir);
  assert.equal(dispatchBehaviorEvent(dir).acknowledged, true);
  assert.equal(subscriptionStatus(dir).offset, 2);
});

test("multiple contiguous typed checkpoints maintain the full journal state", t => {
  const dir = fixture(t, 7);
  const before = readJournal(dir);
  pause(dir);
  assert.equal(archiveJournal(dir, ACK, 3).archived, 3);
  assert.equal(archiveJournal(dir, ACK, 2).archived, 2);
  const report = inspectJournalCheckpoints(dir);
  assert.equal(report.segments.length, 2);
  assert.equal(report.archivedEvents, 5);
  assert.equal(report.activeEvents, 2);
  assert.equal(report.segments[0].start, 1);
  assert.equal(report.segments[1].start, 4);
  assert.equal(report.segments[1].end, 5);
  assert.deepEqual(readJournal(dir), before);
});

test("archive snapshots restore all original events and typed checkpoints", t => {
  const dir = fixture(t, 4);
  const before = readJournal(dir);
  pause(dir);
  archiveJournal(dir, ACK, 3);
  const snap = mkdtempSync(join(tmpdir(), "eldritch-checkpoint-backup-"));
  t.after(() => rmSync(snap, { recursive: true, force: true }));
  backup(snap, dir);
  assert.equal(verifySnapshot(snap).valid, true);
  assert.ok(existsSync(join(snap, "chronicle-archive.json")));
  assert.deepEqual(readJournal(snap), before);
  assert.equal(inspectJournalCheckpoints(snap).typedReplayEquivalent, true);
  const result = restoreDrill(snap, { liveDirectory: dir });
  assert.equal(result.passed, true);
  assert.equal(result.eventCountPreserved, true);
});

test("archive loss and tampering fail closed before new events are committed", t => {
  const dir = fixture(t);
  pause(dir);
  archiveJournal(dir, ACK, 2);
  const file = join(dir, "chronicle-archive.json");
  const original = readFileSync(file, "utf8");
  const state = JSON.parse(original);
  state.segments[0].events[0].magnitude = 50;
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => readJournal(dir), /integrity/i);
  writeFileSync(file, original);
  const identity = readIdentity(dir);
  assert.equal(identity.journalArchiveRequired, true);
  unlinkSync(file);
  assert.throws(() => readJournal(dir), /Required journal archive/);
  assert.throws(() => status(dir), /Required journal archive/);
});

test("journal archive validation requires actual typed Gleam replay equivalence", t => {
  const dir = fixture(t, 4);
  pause(dir);
  archiveJournal(dir, ACK, 3);
  const path = join(dir, "chronicle-archive.json");
  const doc = JSON.parse(readFileSync(path, "utf8"));
  // A writer with filesystem privileges can recalculate unkeyed hashes.
  // The independent typed state proof still rejects altered event meaning.
  const existing = readJournal(dir);
  const segment = doc.segments[0];
  segment.events[0].magnitude += 1;
  segment.replayAnchor.digest = sha(JSON.stringify([
    segment.events[0], ...existing.slice(1),
  ]));
  const { digest, ...body } = segment;
  segment.digest = sha(JSON.stringify(body));
  doc.head = segment.digest;
  writeFileSync(path, JSON.stringify(doc));
  assert.equal(readJournal(dir).length, 4);
  assert.throws(() => inspectJournalCheckpoints(dir), /typed replay checkpoint/);
  assert.throws(() => planJournalCompaction(dir, 2), /typed replay checkpoint/);
});

test("paused archival enforces segment/count limits without dropping history", t => {
  const dir = fixture(t, 17);
  const original = readJournal(dir);
  pause(dir);
  for (let i = 0; i < 16; i++) {
    assert.equal(archiveJournal(dir, ACK, 1).archived, 1);
  }
  assert.equal(inspectJournalCheckpoints(dir).archivedEvents, 16);
  assert.equal(inspectJournalCheckpoints(dir).activeEvents, 1);
  const hot = readFileSync(join(dir, "chronicle.jsonl"), "utf8");
  const archive = readFileSync(join(dir, "chronicle-archive.json"), "utf8");
  assert.equal(planJournalCompaction(dir, 1).capacityReached, true);
  assert.throws(() => archiveJournal(dir, ACK, 1), /capacity/);
  assert.throws(() => archiveJournal(dir, ACK, 0), /1–256/);
  assert.throws(() => planJournalCompaction(dir, 257), /1–256/);
  assert.equal(readFileSync(join(dir, "chronicle.jsonl"), "utf8"), hot);
  assert.equal(readFileSync(join(dir, "chronicle-archive.json"), "utf8"), archive);
  assert.deepEqual(readJournal(dir), original);
});

test("archive manifest symlinks are rejected, including dangling links", t => {
  const dir = fixture(t);
  pause(dir);
  archiveJournal(dir, ACK, 2);
  const archive = join(dir, "chronicle-archive.json");
  const hidden = join(dir, "hidden-journal-backup");
  writeFileSync(hidden, readFileSync(archive));
  unlinkSync(archive);
  symlinkSync(hidden, archive);
  assert.throws(() => inspectJournalCheckpoints(dir), /bounded regular file/);
  unlinkSync(hidden);
  assert.throws(() => readJournal(dir), /symlink/);
});

for (const [target, when] of [
  ["chronicle-archive.json", "before"],
  ["chronicle-archive.json", "after"],
  ["identity.json", "after"],
  ["chronicle.jsonl", "before"],
  ["chronicle.jsonl", "after"],
]) {
  test("SIGKILL " + when + " " + target + " rename preserves full journal", t => {
    const dir = fixture(t, 4);
    const before = readJournal(dir);
    const line = status(dir).line;
    pause(dir);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const original = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  const match = to.endsWith("/" + process.env.CRASH_TARGET);',
      '  if (match && process.env.CRASH_WHEN === "before") process.kill(process.pid, "SIGKILL");',
      '  original(from, to);',
      '  if (match && process.env.CRASH_WHEN === "after") process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { archiveJournal } = await import("./journal-checkpoints.mjs");',
      'archiveJournal(process.env.TEST_DATA, "ARCHIVE_ELDRITCH_JOURNAL", 2);',
    ].join("\n");
    const child = spawnSync(process.execPath,
      ["--input-type=module", "-e", script], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, TEST_DATA: dir,
          CRASH_TARGET: target, CRASH_WHEN: when },
        timeout: 10000,
      });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.deepEqual(readJournal(dir), before);
    assert.equal(inspectJournalCheckpoints(dir).typedReplayEquivalent, true);
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    assert.equal(status(dir).line, line);
    const repaired = archiveJournal(dir, ACK, 2);
    assert.ok(repaired.archived === 0 || repaired.archived === 2);
    assert.deepEqual(readJournal(dir), before);
    assert.equal(inspectJournalCheckpoints(dir).typedReplayEquivalent, true);
    resume(dir);
    recordSignal("heartbeat", 2,
      { directory: dir, key: "post-crash:" + target + ":" + when });
    assert.deepEqual(readJournal(dir).map(row => row.seq), [1, 2, 3, 4, 5]);
  });
}

test("checkpoint high-water proof rejects truncated unarchived hot suffix", t => {
  const dir = fixture(t, 4);
  pause(dir);
  archiveJournal(dir, ACK, 2);
  const hot = join(dir, "chronicle.jsonl");
  const archived = readFileSync(join(dir, "chronicle-archive.json"), "utf8");
  writeFileSync(hot, "");
  assert.throws(() => readJournal(dir), /retained-tail replay anchor/);
  assert.throws(() => inspectJournalCheckpoints(dir), /retained-tail replay anchor/);
  assert.throws(() => archiveJournal(dir, ACK, 2), /retained-tail replay anchor/);
  assert.equal(readFileSync(join(dir, "chronicle-archive.json"), "utf8"), archived);
});

test("existing identity cannot silently initialize a missing hot journal", t => {
  const dir = fixture(t, 2);
  pause(dir);
  archiveJournal(dir, ACK, 1);
  unlinkSync(join(dir, "chronicle.jsonl"));
  assert.throws(() => birth(dir), /Existing organism journal missing/);
  assert.throws(() => readJournal(dir), /ENOENT/);
});

test("journal CLI plan refuses uninitialized storage without creating an identity", t => {
  const root = mkdtempSync(join(tmpdir(), "eldritch-journal-uninitialized-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const absent = join(root, "should-not-be-created");
  const result = spawnSync(process.execPath,
    ["host/cli.mjs", "journal", "plan", "256"], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: absent }, timeout: 10000,
    });
  assert.equal(result.status, 2, result.stderr.toString());
  assert.equal(existsSync(absent), false);
});
