import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync,
  readdirSync, unlinkSync, symlinkSync, utimesSync, lstatSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { archiveJournal } from "./journal-checkpoints.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { restoreDrill } from "./restore-drill.mjs";
import { benchmarkPhysicalArchive } from "./physical-archive-benchmark.mjs";
import {
  physicalArchiveStatus, materializePhysicalArchive,
  readPhysicalArchivedRange, verifyPhysicalArchive,
} from "./journal-physical-archive.mjs";
const ACK = "BUILD_PHYSICAL_ARCHIVE_SEGMENTS";
const JOURNAL_ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const hash = input => createHash("sha256").update(input).digest("hex");
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");
const sidecarDir = dir => join(dir, "chronicle-segments");
const catalog = dir => join(sidecarDir(dir), "catalog.json");

function fixture(t, count = 140) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-physical-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  const events = Array.from({ length: count }, (_, i) => ({
    seq: i + 1, id: "physical-event-" + (i + 1),
    at: 1_700_000_000_000 + i,
    kind: i % 3 === 0 ? "discovery" : "heartbeat",
    magnitude: 1, key: "physical-event:" + i,
  }));
  writeFileSync(join(dir, "chronicle.jsonl"),
    events.map(x => JSON.stringify(x) + "\n").join(""), { mode: 0o600 });
  return { dir, events };
}
function archived(t, count = 140) {
  const { dir, events } = fixture(t, count);
  pause(dir);
  assert.equal(archiveJournal(dir, JOURNAL_ACK, 45).archived, 45);
  assert.equal(archiveJournal(dir, JOURNAL_ACK, 45).archived, 45);
  return { dir, events };
}
function childRun(dir, args) {
  const proc = spawnSync(process.execPath, ["host/cli.mjs", ...args], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ELDRITCH_NATIVE_DATA: dir }, timeout: 12000,
  });
  assert.equal(proc.status, 0, proc.stderr.toString());
  return JSON.parse(proc.stdout.toString());
}

test("explicit paused materialization creates 2 immutable physical segments, preserving original history", t => {
  const { dir, events } = archived(t);
  const source = readFileSync(join(dir, "chronicle-archive.json"), "utf8");
  const hot = readFileSync(join(dir, "chronicle.jsonl"), "utf8");
  assert.equal(physicalArchiveStatus(dir).present, false);
  assert.throws(() => materializePhysicalArchive(dir, "INCORRECT"), /Explicit/);
  resume(dir);
  assert.throws(() => materializePhysicalArchive(dir, ACK), /Pause/);
  pause(dir);
  const built = materializePhysicalArchive(dir, ACK);
  assert.equal(built.filesWritten, 2);
  assert.equal(built.filesReused, 0);
  assert.equal(built.archiveCount, 90);
  assert.equal(physicalArchiveStatus(dir).stale, false);
  const names = readdirSync(sidecarDir(dir));
  assert.equal(names.filter(x => x.startsWith("segment-")).length, 2);
  const selected = readPhysicalArchivedRange(dir, 40, 20);
  assert.deepEqual(selected.events, events.slice(39, 59));
  assert.deepEqual(selected.touchedSegments, [1, 2]);
  assert.equal(selected.physicallySegmented, true);
  assert.equal(selected.sourceArchiveFullyRead, false);
  assert.equal(selected.fullHistoryVerified, false);
  assert.equal(verifyPhysicalArchive(dir).typedReplayVerified, true);
  assert.deepEqual(readJournal(dir), events);
  assert.equal(readFileSync(join(dir, "chronicle-archive.json"), "utf8"), source);
  assert.equal(readFileSync(join(dir, "chronicle.jsonl"), "utf8"), hot);
  assert.equal(materializePhysicalArchive(dir, ACK).filesReused, 2);
});

test("selective read accesses only requested physical segment, not monolithic source JSON", t => {
  const { dir, events } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const script = [
    'import fs from "node:fs";',
    'import { syncBuiltinESMExports } from "node:module";',
    'const original = fs.readFileSync;',
    'const opened = [];',
    'fs.readFileSync = (path, ...args) => {',
    '  if (typeof path === "string") opened.push(path);',
    '  return original(path, ...args);',
    '};',
    'syncBuiltinESMExports();',
    'const { readPhysicalArchivedRange } = await import("./journal-physical-archive.mjs");',
    'const r = readPhysicalArchivedRange(process.env.TEST_DATA, 10, 15);',
    'process.stdout.write(JSON.stringify({ result: r, opened }) + "\\n");',
  ].join("\n");
  const proc = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL(".", import.meta.url), env: { ...process.env, TEST_DATA: dir },
    timeout: 12000,
  });
  assert.equal(proc.status, 0, proc.stderr.toString());
  const report = JSON.parse(proc.stdout);
  assert.deepEqual(report.result.events, events.slice(9, 24));
  assert.deepEqual(report.result.touchedSegments, [1]);
  assert.equal(report.opened.some(p => p.endsWith("/chronicle-archive.json")), false);
  assert.equal(report.opened.some(p => p.endsWith("/chronicle.jsonl")), false);
});

test("source archive growth invalidates catalog until paused rebuild, reusing original immutable segment files", t => {
  const { dir, events } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const earlier = JSON.parse(readFileSync(catalog(dir), "utf8"));
  const oldFiles = earlier.entries.map(x => x.file);
  archiveJournal(dir, JOURNAL_ACK, 20);
  assert.equal(physicalArchiveStatus(dir).stale, true);
  assert.throws(() => readPhysicalArchivedRange(dir, 5, 2), /source changed/);
  const result = materializePhysicalArchive(dir, ACK);
  assert.equal(result.filesReused, 2);
  assert.equal(result.filesWritten, 1);
  assert.equal(result.archiveCount, 110);
  const later = JSON.parse(readFileSync(catalog(dir), "utf8"));
  assert.deepEqual(later.entries.slice(0, 2).map(x => x.file), oldFiles);
  assert.deepEqual(readPhysicalArchivedRange(dir, 105, 6).events, events.slice(104, 110));
});

test("hot suffix appends never imply old archive loss, while full verification stays available", t => {
  const { dir, events } = archived(t);
  materializePhysicalArchive(dir, ACK);
  resume(dir);
  recordSignal("heartbeat", 1, { directory: dir, key: "sidecar-new-hot-event" });
  assert.equal(physicalArchiveStatus(dir).stale, false);
  assert.deepEqual(readPhysicalArchivedRange(dir, 80, 3).events, events.slice(79, 82));
  assert.equal(verifyPhysicalArchive(dir).logicalEvents, 141);
});

test("corrupt selected physical segment fails closed but cannot affect the original journal", t => {
  const { dir, events } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const item = JSON.parse(readFileSync(catalog(dir), "utf8")).entries[0];
  const file = join(sidecarDir(dir), item.file);
  writeFileSync(file, readFileSync(file, "utf8").replace('"magnitude":1', '"magnitude":2'));
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1), /SHA-256 mismatch/);
  assert.throws(() => verifyPhysicalArchive(dir), /SHA-256 mismatch/);
  assert.throws(() => materializePhysicalArchive(dir, ACK), /SHA-256 mismatch/);
  assert.deepEqual(readJournal(dir), events);
});

test("recalculated catalog checksum does not authorize forged physical segment bounds", t => {
  const { dir } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const doc = JSON.parse(readFileSync(catalog(dir), "utf8"));
  doc.entries[1].start = 40;
  const { digest: previous, ...body } = doc;
  doc.digest = hash(JSON.stringify(body));
  writeFileSync(catalog(dir), JSON.stringify(doc));
  assert.throws(() => physicalArchiveStatus(dir), /segment bounds/);
  assert.throws(() => readPhysicalArchivedRange(dir, 55, 3), /segment bounds/);
  assert.throws(() => materializePhysicalArchive(dir, ACK), /segment bounds/);
});

test("missing and symlinked physical copies never change authoritative replay or backups", t => {
  const { dir, events } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const entry = JSON.parse(readFileSync(catalog(dir), "utf8")).entries[0];
  const file = join(sidecarDir(dir), entry.file);
  unlinkSync(file);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1), /ENOENT/);
  symlinkSync(join(dir, "chronicle-archive.json"), file);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1));
  assert.deepEqual(readJournal(dir), events);
  const snapshot = mkdtempSync(join(tmpdir(), "eldritch-physical-backup-"));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  backup(snapshot, dir);
  assert.equal(verifySnapshot(snapshot).valid, true);
  assert.equal(existsSync(sidecarDir(snapshot)), false);
  assert.deepEqual(readJournal(snapshot), events);
  assert.equal(restoreDrill(snapshot, { liveDirectory: dir }).passed, true);
});

test("physical archive catalog symlink and source rewrite fail closed for selective reads", t => {
  const { dir } = archived(t);
  materializePhysicalArchive(dir, ACK);
  const saved = readFileSync(catalog(dir));
  unlinkSync(catalog(dir));
  symlinkSync(join(dir, "chronicle-archive.json"), catalog(dir));
  assert.throws(() => physicalArchiveStatus(dir), /bounded regular file/);
  unlinkSync(catalog(dir));
  writeFileSync(catalog(dir), saved);
  const source = join(dir, "chronicle-archive.json");
  writeFileSync(source, readFileSync(source));
  assert.equal(physicalArchiveStatus(dir).stale, true);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1), /source changed/);
});

test("archive-less organisms do not materialize sidecars or alter identity", t => {
  const { dir } = fixture(t, 5);
  pause(dir);
  assert.throws(() => materializePhysicalArchive(dir, ACK), /no archived journal history/);
  assert.equal(existsSync(sidecarDir(dir)), false);
  assert.equal(physicalArchiveStatus(dir).present, false);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1), /catalog missing/);
});

test("range selection is bounded to original archived sequences and rejects malformed inputs", t => {
  const { dir } = archived(t);
  materializePhysicalArchive(dir, ACK);
  assert.deepEqual(readPhysicalArchivedRange(dir, 90, 1).events.map(x => x.seq), [90]);
  assert.throws(() => readPhysicalArchivedRange(dir, 89, 3), /exceeds archived history/);
  assert.throws(() => readPhysicalArchivedRange(dir, 0, 1), /positive sequence/);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 201), /1–200/);
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 0), /1–200/);
});

for (const [phase, when] of [
  ["segment", "before"], ["segment", "after"],
  ["catalog", "before"], ["catalog", "after"],
]) {
  test("SIGKILL " + when + " physical " + phase + " commit preserves original archive", t => {
    const { dir, events } = archived(t);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const originalLink = fs.linkSync;',
      'const originalRename = fs.renameSync;',
      'fs.linkSync = (from, to) => {',
      '  if (process.env.CRASH_PHASE === "segment" && process.env.CRASH_WHEN === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  originalLink(from, to);',
      '  if (process.env.CRASH_PHASE === "segment" && process.env.CRASH_WHEN === "after")',
      '    process.kill(process.pid, "SIGKILL");',
      '};',
      'fs.renameSync = (from, to) => {',
      '  const match = to.endsWith("/chronicle-segments/catalog.json");',
      '  if (match && process.env.CRASH_PHASE === "catalog" && process.env.CRASH_WHEN === "before")',
      '    process.kill(process.pid, "SIGKILL");',
      '  originalRename(from, to);',
      '  if (match && process.env.CRASH_PHASE === "catalog" && process.env.CRASH_WHEN === "after")',
      '    process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { materializePhysicalArchive } = await import("./journal-physical-archive.mjs");',
      'materializePhysicalArchive(process.env.TEST_DATA, "BUILD_PHYSICAL_ARCHIVE_SEGMENTS");',
    ].join("\n");
    const child = spawnSync(process.execPath,
      ["--input-type=module", "-e", script], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, TEST_DATA: dir, CRASH_PHASE: phase, CRASH_WHEN: when },
        timeout: 15000,
      });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.deepEqual(readJournal(dir), events);
    assert.equal(physicalArchiveStatus(dir).present,
      phase === "catalog" && when === "after");
    const old = new Date(Date.now() - 31_000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    assert.equal(materializePhysicalArchive(dir, ACK).built, true);
    assert.equal(verifyPhysicalArchive(dir).fullHistoryVerified, true);
    assert.deepEqual(readJournal(dir), events);
  });
}

test("local CLI supports non-mutating status, archive range and explicit full verify", t => {
  const { dir, events } = archived(t);
  const missing = childRun(dir, ["journal-segments", "status"]);
  assert.equal(missing.present, false);
  materializePhysicalArchive(dir, ACK);
  const report = childRun(dir, ["journal-segments", "range", "42", "15"]);
  assert.deepEqual(report.events, events.slice(41, 56));
  assert.equal(report.fullHistoryVerified, false);
  assert.equal(childRun(dir, ["journal-segments", "verify"]).typedReplayVerified, true);
  assert.equal(childRun(dir, ["journal-segments", "status"]).stale, false);
});


test("disposable physical archive benchmark matches full original records and remains bounded", () => {
  const evidence = benchmarkPhysicalArchive({ count: 256, samples: 3 });
  assert.equal(evidence.offline, true);
  assert.equal(evidence.isolatedFixture, true);
  assert.equal(evidence.authoritativeComparisonPassed, true);
  assert.equal(evidence.events, 256);
  assert.equal(evidence.selectedEvents, 100);
  for (const metric of Object.values(evidence.measurements)) {
    assert.ok(metric.medianMs >= 0);
    assert.ok(metric.p95Ms >= metric.minMs);
  }
  assert.throws(() => benchmarkPhysicalArchive({ count: 255 }), /256–2048/);
  assert.throws(() => benchmarkPhysicalArchive({ count: 2304 }), /256–2048/);
  assert.throws(() => benchmarkPhysicalArchive({ samples: 2 }), /3–10/);
});
