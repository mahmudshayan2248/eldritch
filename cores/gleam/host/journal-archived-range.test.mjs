import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync,
  existsSync, utimesSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { archiveJournal } from "./journal-checkpoints.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import {
  buildJournalRangeIndex, readIndexedArchivedRange,
  readIndexedLogicalRange, readIndexedHotRange,
  journalIndexStatus, verifyJournalRangeIndex,
} from "./journal-range-index.mjs";

const INDEX_ACK = "BUILD_JOURNAL_RANGE_INDEX";
const ARCHIVE_ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const digest = value => createHash("sha256").update(value).digest("hex");
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");

function fixture(t, count = 180) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-archived-range-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  const events = Array.from({ length: count }, (_, n) => ({
    seq: n + 1, id: "archived-test-" + (n + 1),
    at: 1_700_000_000_000 + n,
    kind: n % 5 === 0 ? "discovery" : "heartbeat",
    magnitude: 1, key: "archived-test:" + n,
  }));
  writeFileSync(join(dir, "chronicle.jsonl"),
    events.map(row => JSON.stringify(row) + "\n").join(""), { mode: 0o600 });
  return { dir, events };
}
function archivedFixture(t) {
  const { dir, events } = fixture(t);
  pause(dir);
  assert.equal(archiveJournal(dir, ARCHIVE_ACK, 70).archived, 70);
  assert.equal(archiveJournal(dir, ARCHIVE_ACK, 40).archived, 40);
  assert.equal(buildJournalRangeIndex(dir, INDEX_ACK).archivedEventsIndexed, 110);
  return { dir, events };
}
function cli(dir, args) {
  const child = spawnSync(process.execPath, ["host/cli.mjs", ...args], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ELDRITCH_NATIVE_DATA: dir },
    timeout: 10_000,
  });
  assert.equal(child.status, 0, child.stderr.toString());
  return JSON.parse(child.stdout.toString());
}

test("schema 2 locators select verified archived event ranges across two segments", t => {
  const { dir, events } = archivedFixture(t);
  const report = journalIndexStatus(dir);
  assert.equal(report.archiveRangeSupported, true);
  assert.equal(report.indexedArchivedEvents, 110);
  assert.equal(report.archiveLocators, 2);
  assert.equal(report.stale, false);
  assert.throws(() => readIndexedArchivedRange(dir, 63, 50), /outside archived/);
  const part = readIndexedArchivedRange(dir, 63, 48);
  assert.equal(part.count, 48);
  assert.deepEqual(part.events, events.slice(62, 110));
});

test("archived-only range crosses segment boundaries, not into the hot file", t => {
  const { dir, events } = archivedFixture(t);
  const part = readIndexedArchivedRange(dir, 60, 45);
  assert.deepEqual(part.events, events.slice(59, 104));
  assert.deepEqual(part.indexedSegmentsSelected, [1, 2]);
  assert.equal(part.archivedSegmentsChecked, 2);
  assert.equal(part.archiveIntegrityVerified, true);
  assert.equal(part.fullHistoryVerified, false);
  assert.equal(part.typedReplayVerified, false);
  assert.throws(() => readIndexedArchivedRange(dir, 105, 7), /outside archived/);
  assert.throws(() => readIndexedArchivedRange(dir, 0, 1), /positive safe/);
  assert.throws(() => readIndexedArchivedRange(dir, 60, 201), /1–200/);
});

test("logical range spans archived/hot boundary with exact contiguous sequence", t => {
  const { dir, events } = archivedFixture(t);
  const result = readIndexedLogicalRange(dir, 100, 30);
  assert.equal(result.archivedEvents, 11);
  assert.equal(result.hotEvents, 19);
  assert.equal(result.fullHistoryVerified, false);
  assert.equal(result.archiveIntegrityVerified, true);
  assert.deepEqual(result.events, events.slice(99, 129));
  assert.deepEqual(readIndexedLogicalRange(dir, 1, 110).events, events.slice(0, 110));
  assert.deepEqual(readIndexedLogicalRange(dir, 111, 69).events, events.slice(110, 179));
  assert.deepEqual(readIndexedHotRange(dir, 111, 50).events, events.slice(110, 160));
  assert.throws(() => readIndexedLogicalRange(dir, 179, 3), /exceeds known history/);
});

test("explicit full verification compares every archived locator and hot chunk", t => {
  const { dir, events } = archivedFixture(t);
  const full = verifyJournalRangeIndex(dir);
  assert.equal(full.fullHistoryVerified, true);
  assert.equal(full.archivedEventsIndexed, 110);
  assert.equal(full.events, events.length);
  assert.deepEqual(readJournal(dir), events);
});

test("new appends stale both archived and mixed range access until rebuild", t => {
  const { dir } = archivedFixture(t);
  resume(dir);
  recordSignal("heartbeat", 1, { directory: dir, key: "archive-range:new" });
  assert.equal(journalIndexStatus(dir).stale, true);
  assert.throws(() => readIndexedArchivedRange(dir, 1, 1), /stale/);
  assert.throws(() => readIndexedLogicalRange(dir, 100, 20), /stale/);
  pause(dir);
  assert.equal(buildJournalRangeIndex(dir, INDEX_ACK).indexedEvents, 71);
  assert.equal(readIndexedLogicalRange(dir, 180, 2).events[1].key, "archive-range:new");
});

test("archive growth invalidates segment locators until explicitly rebuilt", t => {
  const { dir } = archivedFixture(t);
  archiveJournal(dir, ARCHIVE_ACK, 20);
  assert.equal(journalIndexStatus(dir).stale, true);
  assert.throws(() => readIndexedArchivedRange(dir, 60, 3), /stale/);
  const built = buildJournalRangeIndex(dir, INDEX_ACK);
  assert.equal(built.archivedEventsIndexed, 130);
  assert.equal(built.archiveLocators, 3);
  assert.equal(readIndexedArchivedRange(dir, 125, 5).count, 5);
  assert.equal(readIndexedLogicalRange(dir, 129, 4).hotEvents, 2);
});

test("archive corruption is detected even if a previously saved locator looks valid", t => {
  const { dir } = archivedFixture(t);
  const file = join(dir, "chronicle-archive.json");
  const archive = JSON.parse(readFileSync(file, "utf8"));
  archive.segments[0].events[10].magnitude = 100;
  writeFileSync(file, JSON.stringify(archive));
  assert.throws(() => readIndexedArchivedRange(dir, 1, 1), /integrity/i);
  assert.throws(() => readIndexedLogicalRange(dir, 107, 10), /integrity/i);
  assert.throws(() => verifyJournalRangeIndex(dir), /integrity/i);
});

test("archive metadata forgery cannot bypass strict range locator equality", t => {
  const { dir } = archivedFixture(t);
  const file = join(dir, "chronicle-range-index.json");
  const body = JSON.parse(readFileSync(file, "utf8"));
  body.archiveSegments[0].eventDigest = "f".repeat(64);
  const { digest: unused, ...unsealed } = body;
  body.digest = digest(JSON.stringify(unsealed));
  writeFileSync(file, JSON.stringify(body));
  assert.throws(() => readIndexedArchivedRange(dir, 1, 1), /locator integrity mismatch/);
  assert.throws(() => verifyJournalRangeIndex(dir), /locator integrity mismatch/);
});

test("out-of-order archived locators fail even with recalculated index checksum", t => {
  const { dir } = archivedFixture(t);
  const file = join(dir, "chronicle-range-index.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.archiveSegments[1].start = 60;
  const { digest: discarded, ...body } = doc;
  doc.digest = digest(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(doc));
  assert.throws(() => journalIndexStatus(dir), /locator boundaries/);
  assert.throws(() => readIndexedArchivedRange(dir, 40, 2), /locator boundaries/);
});

test("legacy schema 1 hot index remains readable but requires rebuild for archived reads", t => {
  const { dir, events } = archivedFixture(t);
  const file = join(dir, "chronicle-range-index.json");
  const v1 = JSON.parse(readFileSync(file, "utf8"));
  v1.schema = 1;
  delete v1.archiveSegments;
  delete v1.archiveSignature;
  const { digest: oldDigest, ...body } = v1;
  v1.digest = digest(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(v1));
  assert.equal(journalIndexStatus(dir).archiveRangeSupported, false);
  assert.deepEqual(readIndexedHotRange(dir, 111, 4).events, events.slice(110, 114));
  assert.throws(() => readIndexedArchivedRange(dir, 1, 1), /requires schema 2/);
  assert.throws(() => readIndexedLogicalRange(dir, 100, 20), /requires schema 2/);
  buildJournalRangeIndex(dir, INDEX_ACK);
  assert.equal(readIndexedArchivedRange(dir, 1, 1).count, 1);
});

test("archive-free index continues to serve logical hot ranges without an archive", t => {
  const { dir, events } = fixture(t, 120);
  pause(dir);
  buildJournalRangeIndex(dir, INDEX_ACK);
  const report = journalIndexStatus(dir);
  assert.equal(report.indexedArchivedEvents, 0);
  assert.equal(report.archiveLocators, 0);
  assert.deepEqual(readIndexedLogicalRange(dir, 20, 40).events, events.slice(19, 59));
  assert.throws(() => readIndexedArchivedRange(dir, 1, 1), /outside archived/);
});

test("archival index stays rebuildable and is never included in verified backup", t => {
  const { dir, events } = archivedFixture(t);
  const snapshot = mkdtempSync(join(tmpdir(), "eldritch-archive-range-backup-"));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  backup(snapshot, dir);
  assert.equal(verifySnapshot(snapshot).valid, true);
  assert.equal(existsSync(join(snapshot, "chronicle-range-index.json")), false);
  assert.deepEqual(readJournal(snapshot), events);
  assert.equal(journalIndexStatus(snapshot).present, false);
});

for (const when of ["before", "after"]) {
  test("SIGKILL " + when + " v2 index atomic rename leaves restorable original history", t => {
    const { dir, events } = fixture(t, 110);
    pause(dir);
    archiveJournal(dir, ARCHIVE_ACK, 50);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const rename = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  if (to.endsWith("/chronicle-range-index.json") && process.env.WHEN === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  rename(from, to);',
      '  if (to.endsWith("/chronicle-range-index.json")) process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { buildJournalRangeIndex } = await import("./journal-range-index.mjs");',
      'buildJournalRangeIndex(process.env.TEST_DATA, "BUILD_JOURNAL_RANGE_INDEX");',
    ].join("\n");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TEST_DATA: dir, WHEN: when }, timeout: 10_000,
    });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.deepEqual(readJournal(dir), events);
    assert.equal(journalIndexStatus(dir).present, when === "after");
    const old = new Date(Date.now() - 31_000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    buildJournalRangeIndex(dir, INDEX_ACK);
    assert.deepEqual(readIndexedLogicalRange(dir, 45, 12).events, events.slice(44, 56));
    assert.equal(verifyJournalRangeIndex(dir).fullHistoryVerified, true);
  });
}

test("local CLI archived and logical range commands are inspection-only", t => {
  const { dir, events } = archivedFixture(t);
  const a = cli(dir, ["journal-index", "archive-range", "60", "20"]);
  const b = cli(dir, ["journal-index", "logical-range", "105", "20"]);
  assert.deepEqual(a.events, events.slice(59, 79));
  assert.deepEqual(b.events, events.slice(104, 124));
  assert.equal(a.fullHistoryVerified, false);
  assert.equal(b.fullHistoryVerified, false);
});
