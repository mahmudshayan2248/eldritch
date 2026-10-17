import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, status } from "./runtime.mjs";
import { readJournal, readRhythms } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { createOrganismCheckpoint } from "./organism-checkpoint.mjs";
import { benchmarkReplay } from "./replay-benchmark.mjs";

const TOKEN = "CREATE_TYPED_ORGANISM_CHECKPOINT";
function fixture(t, { checkpoint = false, lowEnergy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-io-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  if (lowEnergy) {
    recordSignal("heartbeat", 95, {
      directory: dir, key: "probe:existing",
    });
  } else {
    const at = 1_700_000_000_000;
    const rows = Array.from({ length: 12 }, (_, i) => ({
      seq: i + 1, id: "probe-" + i, at: at + i,
      kind: i % 2 ? "discovery" : "heartbeat",
      magnitude: 1, key: i === 0 ? "probe:existing" : "probe:" + i,
    }));
    writeFileSync(join(dir, "chronicle.jsonl"),
      rows.map(row => JSON.stringify(row) + "\n").join(""));
  }
  if (checkpoint) {
    changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
    createOrganismCheckpoint(dir, TOKEN);
    changeInterlock(dir, "running", "RESUME_ELDRITCH");
  }
  return dir;
}

// Instrument in an isolated subprocess before the store is imported.
// ESM imports readFileSync by name; syncBuiltinESMExports makes the
// intercepted read visible without altering application source files.
function traceOperation(dir, operation) {
  const script = [
    'import fs from "node:fs";',
    'import { syncBuiltinESMExports } from "node:module";',
    'const original = fs.readFileSync;',
    'let journalReads = 0;',
    'fs.readFileSync = (path, ...args) => {',
    '  if (String(path).endsWith("/chronicle.jsonl")) journalReads++;',
    '  return original(path, ...args);',
    '};',
    'syncBuiltinESMExports();',
    'const { recordSignal, tick, status } = await import("./runtime.mjs");',
    'const { readRhythms } = await import("./store.mjs");',
    'const dir = process.env.PROBE_DATA;',
    'let result;',
    'if (process.env.PROBE_ACTION === "new")',
    '  result = recordSignal("heartbeat", 1, { directory: dir, key: "probe:new" });',
    'else if (process.env.PROBE_ACTION === "duplicate")',
    '  result = recordSignal("heartbeat", 1, { directory: dir, key: "probe:existing" });',
    'else if (process.env.PROBE_ACTION === "status")',
    '  result = { status: status(dir) };',
    'else {',
    '  const next = readRhythms(dir).heartbeat.nextDueMs;',
    '  result = tick(dir, process.env.PROBE_ACTION === "due" ? next + 1 : next - 1);',
    '}',
    'process.stdout.write(JSON.stringify({ reads: journalReads,',
    '  count: result.status.eventCount, due: result.due,',
    '  duplicate: result.duplicate }) + "\\n");',
  ].join("\n");
  const child = spawnSync(process.execPath,
    ["--input-type=module", "-e", script], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, PROBE_DATA: dir, PROBE_ACTION: operation },
      timeout: 10000,
    });
  assert.equal(child.status, 0, child.stderr.toString());
  return JSON.parse(child.stdout.toString());
}

test("signal append uses exactly one preflight and one append revalidation", t => {
  const dir = fixture(t, { checkpoint: true });
  assert.deepEqual(traceOperation(dir, "new"), { reads: 2, count: 13, duplicate: false });
  assert.equal(readJournal(dir).length, 13);
  assert.equal(status(dir).eventCount, 13);
});

test("duplicate signals preserve idempotency without reopening journal", t => {
  const dir = fixture(t, { checkpoint: true });
  assert.deepEqual(traceOperation(dir, "duplicate"), {
    reads: 1, count: 12, duplicate: true,
  });
  assert.equal(readJournal(dir).length, 12);
});

test("unscheduled heartbeat needs only a single verified journal read", t => {
  const dir = fixture(t, { checkpoint: true });
  const result = traceOperation(dir, "not-due");
  assert.deepEqual(result, { reads: 1, count: 12, due: false });
  assert.equal(readJournal(dir).length, 12);
});

test("scheduled heartbeat reuses verified events for final status", t => {
  const dir = fixture(t, { checkpoint: true });
  const result = traceOperation(dir, "due");
  assert.deepEqual(result, { reads: 2, count: 13, due: true });
  assert.equal(readJournal(dir).length, 13);
  assert.equal(status(dir).eventCount, 13);
});

test("energy recovery plus heartbeat avoids rescan between append operations", t => {
  const dir = fixture(t, { lowEnergy: true, checkpoint: true });
  const result = traceOperation(dir, "due");
  assert.deepEqual(result, { reads: 3, count: 3, due: true });
  assert.deepEqual(readJournal(dir).map(x => x.kind),
    ["heartbeat", "recover", "heartbeat"]);
  assert.equal(status(dir).eventCount, 3);
});

test("public read-only status still performs fresh full journal validation", t => {
  const dir = fixture(t, { checkpoint: true });
  assert.deepEqual(traceOperation(dir, "status"), { reads: 1, count: 12 });
  const hot = join(dir, "chronicle.jsonl");
  const original = readFileSync(hot, "utf8");
  writeFileSync(hot, original.slice(0, -4));
  assert.throws(() => status(dir), /Incomplete final journal record/);
});

test("bounded benchmark measures all paths using disposable records", () => {
  const result = benchmarkReplay({ count: 128, samples: 3 });
  assert.equal(result.isolatedFixture, true);
  assert.equal(result.offline, true);
  assert.equal(result.count, 128);
  assert.equal(result.typedFullReplayEquivalent, true);
  assert.equal(result.checkpointSuffixEvents, 0);
  for (const measure of Object.values(result.measurements)) {
    assert.ok(measure.medianMs >= 0);
    assert.ok(measure.p95Ms >= measure.minMs);
  }
  assert.throws(() => benchmarkReplay({ count: 8193, samples: 3 }), /1–8192/);
  assert.throws(() => benchmarkReplay({ count: 1, samples: 2 }), /3–20/);
});
