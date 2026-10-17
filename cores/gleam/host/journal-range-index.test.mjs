import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync,
  lstatSync, unlinkSync, symlinkSync, utimesSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth, recordSignal, replay, backup } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { archiveJournal } from "./journal-checkpoints.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { benchmarkJournalIndex } from "./journal-index-benchmark.mjs";
import {
  buildJournalRangeIndex, journalIndexStatus, readIndexedHotRange,
  verifyJournalRangeIndex,
} from "./journal-range-index.mjs";

const ACK = "BUILD_JOURNAL_RANGE_INDEX";
const J_ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const sha = value => createHash("sha256").update(value).digest("hex");

function fixture(t, count = 145) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-hot-index-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  birth(dir);
  const events = Array.from({ length: count }, (_, index) => ({
    seq: index + 1, id: "indexed-event-" + (index + 1),
    at: 1_700_000_000_000 + index,
    kind: index % 3 === 0 ? "discovery" : "heartbeat",
    magnitude: 1, key: "indexed:" + index,
  }));
  writeFileSync(join(dir, "chronicle.jsonl"),
    events.map(row => JSON.stringify(row) + "\n").join(""), { mode: 0o600 });
  return { dir, events };
}
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");

test("index must be explicitly created while paused and never replaces authority", t => {
  const { dir, events } = fixture(t);
  const state = replay(dir);
  assert.equal(journalIndexStatus(dir).present, false);
  assert.throws(() => readIndexedHotRange(dir, 10, 2), /missing/);
  assert.throws(() => buildJournalRangeIndex(dir, ACK), /Pause/);
  assert.throws(() => buildJournalRangeIndex(dir, "BAD"), /Explicit/);
  pause(dir);
  const built = buildJournalRangeIndex(dir, ACK);
  assert.equal(built.built, true);
  assert.equal(built.indexedEvents, 145);
  assert.equal(built.chunks, 3);
  assert.deepEqual(replay(dir), state);
  const range = readIndexedHotRange(dir, 62, 9);
  assert.deepEqual(range.events, events.slice(61, 70));
  assert.equal(range.fullHistoryVerified, false);
  assert.equal(range.scope, "selected-physical-chunks");
  assert.equal(verifyJournalRangeIndex(dir).fullHistoryVerified, true);
  assert.deepEqual(readJournal(dir), events);
});

test("ranges crossing multiple indexed chunks remain precise and bounded", t => {
  const { dir, events } = fixture(t, 200);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  assert.deepEqual(readIndexedHotRange(dir, 1, 200).events, events);
  assert.deepEqual(readIndexedHotRange(dir, 64, 130).events, events.slice(63, 193));
  assert.deepEqual(readIndexedHotRange(dir, 200, 1).events, [events.at(-1)]);
  assert.throws(() => readIndexedHotRange(dir, 2, 200), /outside/);
  assert.throws(() => readIndexedHotRange(dir, 0, 1), /outside/);
  assert.throws(() => readIndexedHotRange(dir, 1, 201), /1–200/);
  assert.throws(() => readIndexedHotRange(dir, 1, 0), /1–200/);
});

test("append makes the index stale until an explicit paused rebuild", t => {
  const { dir } = fixture(t, 12);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  resume(dir);
  recordSignal("heartbeat", 1, { directory: dir, key: "post-index" });
  const report = journalIndexStatus(dir);
  assert.equal(report.present, true);
  assert.equal(report.stale, true);
  assert.throws(() => readIndexedHotRange(dir, 1, 1), /stale/);
  assert.throws(() => verifyJournalRangeIndex(dir), /stale/);
  pause(dir);
  assert.equal(buildJournalRangeIndex(dir, ACK).indexedEvents, 13);
  assert.equal(journalIndexStatus(dir).stale, false);
  assert.equal(readIndexedHotRange(dir, 13, 1).events[0].key, "post-index");
  assert.equal(verifyJournalRangeIndex(dir).events, 13);
});

test("archived history is never misrepresented as an indexed hot range", t => {
  const { dir, events } = fixture(t, 130);
  pause(dir);
  assert.equal(archiveJournal(dir, J_ACK, 70).archived, 70);
  const built = buildJournalRangeIndex(dir, ACK);
  assert.equal(built.indexedEvents, 60);
  assert.equal(journalIndexStatus(dir).startSequence, 71);
  assert.throws(() => readIndexedHotRange(dir, 70, 1), /outside.*hot journal/);
  assert.deepEqual(readIndexedHotRange(dir, 71, 50).events, events.slice(70, 120));
  assert.equal(verifyJournalRangeIndex(dir).events, 130);
  archiveJournal(dir, J_ACK, 5);
  assert.equal(journalIndexStatus(dir).stale, true);
  assert.throws(() => readIndexedHotRange(dir, 71, 1), /stale/);
  buildJournalRangeIndex(dir, ACK);
  assert.equal(journalIndexStatus(dir).startSequence, 76);
  assert.deepEqual(readIndexedHotRange(dir, 76, 1).events, [events[75]]);
});

test("a corrupt archive blocks indexed access instead of bypassing source history", t => {
  const { dir } = fixture(t, 20);
  pause(dir);
  archiveJournal(dir, J_ACK, 5);
  buildJournalRangeIndex(dir, ACK);
  const file = join(dir, "chronicle-archive.json");
  const body = JSON.parse(readFileSync(file, "utf8"));
  body.segments[0].events[0].magnitude = 99;
  writeFileSync(file, JSON.stringify(body));
  assert.throws(() => journalIndexStatus(dir), /integrity/i);
  assert.throws(() => readIndexedHotRange(dir, 6, 1), /integrity/i);
});

test("selected chunk bytes remain hash-checked even with spoofed index metadata", t => {
  const { dir } = fixture(t, 120);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  const hot = join(dir, "chronicle.jsonl");
  const content = readFileSync(hot, "utf8");
  writeFileSync(hot, content.replace('"magnitude":1', '"magnitude":2'));
  // A compromised writer can recalculate a sidecar checksum and metadata,
  // but cannot make a selected old chunk match its saved content hash.
  const file = join(dir, "chronicle-range-index.json");
  const index = JSON.parse(readFileSync(file, "utf8"));
  const st = lstatSync(hot);
  index.signature = {
    size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
    ino: st.ino, dev: st.dev,
  };
  const { digest: original, ...body } = index;
  index.digest = sha(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(index));
  assert.throws(() => readIndexedHotRange(dir, 1, 1), /chunk integrity mismatch/);
  assert.throws(() => verifyJournalRangeIndex(dir), /full hot-content proof mismatch/);
});

test("index schema, checksum and physical boundaries fail closed on corruption", t => {
  const { dir } = fixture(t, 10);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  const file = join(dir, "chronicle-range-index.json");
  const original = readFileSync(file, "utf8");
  const index = JSON.parse(original);
  index.chunks[0].offset = 1;
  writeFileSync(file, JSON.stringify(index));
  assert.throws(() => journalIndexStatus(dir), /checksum/);
  const { digest: originalDigest, ...body } = index;
  index.digest = sha(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(index));
  assert.throws(() => journalIndexStatus(dir), /chunk boundaries/);
  writeFileSync(file, original);
  assert.equal(journalIndexStatus(dir).stale, false);
});

test("missing and symlinked indexes refuse indexed access but never block full replay", t => {
  const { dir, events } = fixture(t, 3);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  const file = join(dir, "chronicle-range-index.json");
  unlinkSync(file);
  assert.throws(() => readIndexedHotRange(dir, 1, 1), /missing/);
  assert.deepEqual(readJournal(dir), events);
  symlinkSync(join(dir, "unavailable"), file);
  assert.throws(() => journalIndexStatus(dir), /bounded regular file/);
  assert.throws(() => readIndexedHotRange(dir, 1, 1), /bounded regular file/);
  assert.deepEqual(readJournal(dir), events);
});

test("optional index is not included in authoritative backups or restore safety", t => {
  const { dir, events } = fixture(t, 10);
  pause(dir);
  buildJournalRangeIndex(dir, ACK);
  const destination = mkdtempSync(join(tmpdir(), "eldritch-index-backup-"));
  t.after(() => rmSync(destination, { force: true, recursive: true }));
  backup(destination, dir);
  assert.equal(verifySnapshot(destination).valid, true);
  assert.equal(existsSync(join(destination, "chronicle-range-index.json")), false);
  assert.deepEqual(readJournal(destination), events);
  assert.equal(journalIndexStatus(destination).present, false);
});

for (const when of ["before", "after"]) {
  test("SIGKILL " + when + " atomic index rename preserves old-or-new valid evidence", t => {
    const { dir, events } = fixture(t, 20);
    pause(dir);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const rename = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  if (to.endsWith("/chronicle-range-index.json") && process.env.CRASH_WHEN === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  rename(from, to);',
      '  if (to.endsWith("/chronicle-range-index.json")) process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { buildJournalRangeIndex } = await import("./journal-range-index.mjs");',
      'buildJournalRangeIndex(process.env.TEST_DATA, "BUILD_JOURNAL_RANGE_INDEX");',
    ].join("\n");
    const child = spawnSync(process.execPath,
      ["--input-type=module", "-e", script], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, TEST_DATA: dir, CRASH_WHEN: when },
        timeout: 10000,
      });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.deepEqual(readJournal(dir), events);
    assert.equal(journalIndexStatus(dir).present, when === "after");
    const stale = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), stale, stale);
    buildJournalRangeIndex(dir, ACK);
    assert.equal(verifyJournalRangeIndex(dir).fullHistoryVerified, true);
  });
}

test("read-only CLI commands never initialize missing organism data", t => {
  const root = mkdtempSync(join(tmpdir(), "eldritch-index-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const absent = join(root, "missing");
  for (const args of [
    ["journal-index", "status"],
    ["journal-index", "verify"],
    ["journal-index", "range", "1", "1"],
  ]) {
    const proc = spawnSync(process.execPath, ["host/cli.mjs", ...args], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: absent },
      timeout: 10000,
    });
    if (args[1] === "status") {
      // There is no index, so status is a safe read-only absence report.
      assert.equal(proc.status, 0, proc.stderr.toString());
      assert.equal(JSON.parse(proc.stdout).present, false);
    } else {
      assert.equal(proc.status, 2, proc.stderr.toString());
    }
    assert.equal(existsSync(absent), false);
  }
});


test("isolated index benchmark preserves independent range equality and safe bounds", () => {
  const report = benchmarkJournalIndex({ count: 200, samples: 3 });
  assert.equal(report.isolatedFixture, true);
  assert.equal(report.offline, true);
  assert.equal(report.authoritativeComparisonPassed, true);
  assert.equal(report.queryEvents, 100);
  assert.equal(report.selectiveReadScope, "selected-physical-chunks");
  for (const item of Object.values(report.measurements)) {
    assert.ok(item.medianMs >= 0);
    assert.ok(item.p95Ms >= item.minMs);
  }
  assert.throws(() => benchmarkJournalIndex({ count: 199 }), /200–8192/);
  assert.throws(() => benchmarkJournalIndex({ count: 8193 }), /200–8192/);
  assert.throws(() => benchmarkJournalIndex({ samples: 2 }), /3–20/);
});
