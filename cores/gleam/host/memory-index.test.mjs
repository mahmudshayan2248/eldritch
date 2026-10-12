import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { normalizeObservation, storeRecord } from "./memory.mjs";
import { rebuildMemoryIndex, retrieveMemory, memoryIndexStatus } from "./memory-index.mjs";
import { installRules, schedule, execute, tasks } from "./behavior-runtime.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { changeInterlock } from "./resilience-state.mjs";

for (const phase of ["before", "after"]) {
  test(`memory index SIGKILL ${phase} rename requires a verified generation`, t => {
    const dir = mkdtempSync(join(tmpdir(), "eldritch-index-crash-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    birth(dir); rebuildMemoryIndex(dir);
    const file = join(dir, "memory-index.json");
    const before = readFileSync(file, "utf8");
    storeRecord(dir, normalizeObservation({ name: "Fixture", url: "https://example.org/feed" },
      { id: "1", title: "Crash recovery", summary: "sourced observation" }), "eldritch-fixture", 1);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to.endsWith('/memory-index.json') && '${phase}' === 'before') process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (to.endsWith('/memory-index.json')) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { rebuildMemoryIndex } = await import('./memory-index.mjs');
      rebuildMemoryIndex(process.env.TEST_DATA);
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, timeout: 10000 });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    if (phase === "before") {
      assert.equal(readFileSync(file, "utf8"), before);
      assert.throws(() => memoryIndexStatus(dir), /stale/);
    } else assert.equal(memoryIndexStatus(dir).documents, 1);
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    rebuildMemoryIndex(dir);
    assert.equal(retrieveMemory(dir, "crash").length, 1);
  });
}

test("verified memory retrieval links sourced revisions and enriches behavior summaries", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-memory-index-"));
  const copy = mkdtempSync(join(tmpdir(), "eldritch-memory-index-copy-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(copy, { recursive: true, force: true }); });
  birth(dir);
  const source = { name: "Approved fixture", url: "https://example.org/feed.json" };
  const remember = (summary, at, origin = "eldritch-fixture") => storeRecord(dir,
    normalizeObservation(source, { id: "release-1", title: "Durable network recovery", summary }), origin, at).record;
  const older = remember("Initial lease protocol", 100);
  const newer = remember("Improved lease protocol", 200);
  assert.equal(memoryIndexStatus(dir).indexed, false);
  assert.equal(rebuildMemoryIndex(dir).relationships, 1);
  const matches = retrieveMemory(dir, "durable lease");
  assert.equal(matches.length, 2);
  assert.deepEqual(matches[0].relationships, [{ type: "observed_revision", from: older.hash,
    to: newer.hash, source: source.url, itemId: "release-1" }]);
  assert.equal(retrieveMemory(dir, "nonexistent").length, 0);
  assert.throws(() => retrieveMemory(dir, "lease", 101), /Invalid/);
  storeRecord(dir, normalizeObservation(source, { id: "future", title: "Future observation", summary: "hidden" }),
    "eldritch-fixture", Date.now() + 60000);
  rebuildMemoryIndex(dir);
  installRules(dir, [{ id: "summary", on: "discovery", action: "summarize", priority: 20,
    cost: 2, dependsOn: [], approval: false }]);
  recordSignal("discovery", 1, { directory: dir });
  schedule(dir);
  const result = execute(dir).results[0].result;
  assert.equal(result.memory.observations.length, 2);
  assert.equal(result.memory.relationships.length, 1);
  assert.equal(result.memory.observations[0].origin, "eldritch-fixture");
  backup(copy, dir);
  assert.equal(verifySnapshot(copy).valid, true);
  assert.deepEqual(retrieveMemory(copy, "durable"), retrieveMemory(dir, "durable"));
  remember("Third observed version", 400);
  assert.throws(() => retrieveMemory(dir, "durable"), /stale/);
  rebuildMemoryIndex(dir);
  const file = join(dir, "memory-index.json");
  const before = readFileSync(file, "utf8");
  const damaged = JSON.parse(before); damaged.relationships[0].source = "https://evil.example/";
  writeFileSync(file, JSON.stringify(damaged));
  assert.throws(() => retrieveMemory(dir, "durable"), /integrity/);
  writeFileSync(file, before);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => rebuildMemoryIndex(dir), /emergency/);
});

test("stale index rejects summary execution without committing partial tasks", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-memory-stale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  rebuildMemoryIndex(dir);
  storeRecord(dir, normalizeObservation({ name: "Fixture", url: "https://example.org/feed" },
    { id: "1", title: "New observation", summary: "provenance" }), "eldritch-fixture", 1);
  installRules(dir, [{ id: "summary", on: "discovery", action: "summarize", priority: 1,
    cost: 1, dependsOn: [], approval: false }]);
  recordSignal("discovery", 1, { directory: dir });
  schedule(dir);
  assert.throws(() => execute(dir), /stale/);
  assert.equal(tasks(dir)[0].state, "pending");
  rebuildMemoryIndex(dir);
  assert.equal(execute(dir).executed, 1);
});
