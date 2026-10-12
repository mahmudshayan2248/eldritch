import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  birth, status, replay, recordSignal, tick, evolve, backup,
} from "./runtime.mjs";
import { readRhythms, writeRhythms, withExclusive } from "./store.mjs";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "eldritch-native-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("identity is persistent and replay is deterministic", (t) => {
  const dir = fixture(t);
  const id = birth(dir).id;
  assert.equal(birth(dir).id, id);
  const first = recordSignal("heartbeat", 3, { directory: dir, key: "beat:1" });
  const second = recordSignal("heartbeat", 3, { directory: dir, key: "beat:1" });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(status(dir).eventCount, 1);
  assert.match(replay(dir).state.identity, /^eldritch-/);
  assert.match(status(dir).line, /energy=97/);
});

test("rhythm catches up without replaying missed ticks", (t) => {
  const dir = fixture(t);
  birth(dir);
  const schedule = readRhythms(dir);
  const now = schedule.heartbeat.nextDueMs + 100;
  const first = tick(dir, now);
  assert.equal(first.due, true);
  assert.equal(first.status.eventCount, 1);
  const second = tick(dir, now);
  assert.equal(second.due, false);
  assert.equal(second.status.eventCount, 1);
  const third = tick(dir, now + 3 * 60_000);
  assert.equal(third.due, true);
  assert.equal(third.status.eventCount, 2);
  assert.ok(third.status.nextHeartbeat > now + 3 * 60_000);
});

test("journal idempotency survives schedule rollback", (t) => {
  const dir = fixture(t);
  birth(dir);
  const original = readRhythms(dir);
  const now = original.heartbeat.nextDueMs + 1_000;
  tick(dir, now);
  writeRhythms(dir, original);
  const retried = tick(dir, now);
  assert.equal(retried.emitted.duplicate, true);
  assert.equal(status(dir).eventCount, 1);
});

test("high-severity alarm blocks automatic heartbeat", (t) => {
  const dir = fixture(t);
  birth(dir);
  recordSignal("alarm", 95, { directory: dir });
  const now = readRhythms(dir).heartbeat.nextDueMs + 100;
  const result = tick(dir, now);
  assert.equal(result.emitted, null);
  assert.equal(result.status.quarantine, true);
  assert.equal(result.status.eventCount, 1);
});

test("unrecognized events and unbounded magnitudes are rejected", (t) => {
  const dir = fixture(t);
  birth(dir);
  assert.throws(() => recordSignal("execute_shell", 1, { directory: dir }));
  assert.throws(() => recordSignal("heartbeat", 9999, { directory: dir }));
});

test("exclusive lock blocks overlapping writers", (t) => {
  const dir = fixture(t);
  birth(dir);
  withExclusive(dir, () => {
    assert.throws(
      () => recordSignal("heartbeat", 1, { directory: dir }),
      /locked|lock/i,
    );
  });
});

test("numeric experiments are stable and do not execute generated code", () => {
  assert.deepEqual(evolve(1234), evolve(1234));
  assert.throws(() => evolve(-1));
});

test("backup preserves identity and immutable event history", (t) => {
  const dir = fixture(t);
  const backupDir = fixture(t);
  birth(dir);
  recordSignal("heartbeat", 2, { directory: dir });
  backup(backupDir, dir);
  assert.equal(status(backupDir).identity, status(dir).identity);
  assert.equal(status(backupDir).eventCount, 1);
});
