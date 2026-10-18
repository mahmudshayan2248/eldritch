// Phase 11: adversarial trust-boundary tests for derived physical archive copies.
// These tests use disposable data only; no deployed workers or authoritative repairs.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { archiveJournal } from "./journal-checkpoints.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  materializePhysicalArchive, readPhysicalArchivedRange, verifyPhysicalArchive,
} from "./journal-physical-archive.mjs";

function archivedFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-adversarial-segments-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  const events = Array.from({ length: 140 }, (_, i) => ({
    seq: i + 1,
    id: "adversarial-event-" + (i + 1),
    at: 1_700_000_000_000 + i,
    kind: i % 3 === 0 ? "discovery" : "heartbeat",
    magnitude: 1,
    key: "adversarial-key-" + i,
  }));
  writeFileSync(join(dir, "chronicle.jsonl"),
    events.map(event => JSON.stringify(event) + "\n").join(""),
    { mode: 0o600 });
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  for (let i = 0; i < 2; i++) {
    assert.equal(archiveJournal(dir, "ARCHIVE_ELDRITCH_JOURNAL", 45).archived, 45);
  }
  materializePhysicalArchive(dir, "BUILD_PHYSICAL_ARCHIVE_SEGMENTS");
  const original = readJournal(dir);
  assert.deepEqual(original, events);
  const catalog = JSON.parse(readFileSync(
    join(dir, "chronicle-segments", "catalog.json"), "utf8"));
  assert.equal(catalog.entries.length, 2);
  return { dir, events, catalog };
}

test("unselected physical segment corruption is not silently represented as full verification", t => {
  const { dir, events, catalog } = archivedFixture(t);
  const unselected = join(dir, "chronicle-segments", catalog.entries[1].file);
  const bytes = readFileSync(unselected, "utf8");
  // A same-length mutation leaves file metadata size unchanged.
  const modified = bytes.replace('"magnitude":1', '"magnitude":2');
  assert.notEqual(modified, bytes);
  writeFileSync(unselected, modified);
  const selected = readPhysicalArchivedRange(dir, 2, 4);
  assert.deepEqual(selected.events, events.slice(1, 5));
  assert.deepEqual(selected.touchedSegments, [1]);
  assert.equal(selected.fullHistoryVerified, false);
  assert.equal(selected.sourceArchiveFullyRead, false);
  assert.throws(() => readPhysicalArchivedRange(dir, 50, 2), /SHA-256 mismatch/);
  assert.throws(() => verifyPhysicalArchive(dir), /SHA-256 mismatch/);
  assert.deepEqual(readJournal(dir), events);
});

test("physically copied segment cannot be trusted after its own content changes", t => {
  const { dir, events, catalog } = archivedFixture(t);
  const selectedFile = join(dir, "chronicle-segments", catalog.entries[0].file);
  const original = readFileSync(selectedFile, "utf8");
  const changed = original.replace('"magnitude":1', '"magnitude":2');
  assert.notEqual(original, changed);
  writeFileSync(selectedFile, changed);
  assert.equal(statSync(selectedFile).size, Buffer.byteLength(original));
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1), /SHA-256 mismatch/);
  assert.deepEqual(readJournal(dir), events);
});

test("authoritative source remains accessible if derived segment catalog is invalid", t => {
  const { dir, events } = archivedFixture(t);
  const path = join(dir, "chronicle-segments", "catalog.json");
  const catalog = JSON.parse(readFileSync(path, "utf8"));
  catalog.archiveCount += 1;
  writeFileSync(path, JSON.stringify(catalog));
  assert.throws(() => readPhysicalArchivedRange(dir, 1, 1));
  assert.throws(() => verifyPhysicalArchive(dir));
  assert.deepEqual(readJournal(dir), events);
});
