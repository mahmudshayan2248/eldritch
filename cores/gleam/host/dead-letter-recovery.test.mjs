import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { installRules, tasks } from "./behavior-runtime.mjs";
import {
  dispatchBehaviorEvent, subscriptionStatus, replaySubscriptionDeadLetter,
} from "./event-subscriptions.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";

const ACK = "REPLAY_BEHAVIOR_DEAD_LETTER";
const rule = {
  id: "summarize", on: "discovery", action: "summarize",
  priority: 10, cost: 1, dependsOn: [], approval: true,
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-dead-replay-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  birth(dir);
  installRules(dir, [rule]);
  recordSignal("discovery", 1, { directory: dir });
  writeFileSync(join(dir, "behavior-rules.json"), "null");
  assert.equal(dispatchBehaviorEvent(dir, 1000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 2000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 4000).deadLettered, true);
  assert.equal(subscriptionStatus(dir).offset, 1);
  assert.equal(subscriptionStatus(dir).deadLetters[0].attempts, 3);
  return dir;
}

test("operator replay is idempotent, retains provenance and cannot bypass approval", t => {
  const dir = fixture(t);
  const before = subscriptionStatus(dir).deadLetters[0];
  installRules(dir, [rule]);
  assert.throws(() => replaySubscriptionDeadLetter(dir, 1, "no", 5000),
    /Explicit/);
  assert.throws(() => replaySubscriptionDeadLetter(dir, 2, ACK, 5000),
    /Unknown subscription/);
  assert.equal(subscriptionStatus(dir).deadLetters[0].recovery, undefined);
  const result = replaySubscriptionDeadLetter(dir, 1, ACK, 5000);
  assert.deepEqual(result, {
    sequence: 1, recovered: true, failed: false,
    exhausted: false, attempts: 1,
  });
  const entry = subscriptionStatus(dir).deadLetters[0];
  assert.equal(entry.sequence, before.sequence);
  assert.equal(entry.eventHash, before.eventHash);
  assert.equal(entry.attempts, 3);
  assert.equal(entry.reason, before.reason);
  assert.equal(entry.recovery.status, "recovered");
  assert.equal(tasks(dir).length, 1);
  assert.equal(tasks(dir)[0].state, "awaiting_approval");
  assert.equal(replaySubscriptionDeadLetter(dir, 1, ACK, 6000).alreadyRecovered, true);
  assert.equal(tasks(dir).length, 1);
  assert.equal(subscriptionStatus(dir).offset, 1);
});

test("replay failures have bounded attempts, exact retry gates and exhausted status", t => {
  const dir = fixture(t);
  const first = replaySubscriptionDeadLetter(dir, 1, ACK, 5000);
  assert.equal(first.failed, true);
  assert.equal(first.attempts, 1);
  assert.equal(subscriptionStatus(dir).deadLetters[0].recovery.readyAt, 6000);
  assert.equal(replaySubscriptionDeadLetter(dir, 1, ACK, 5999).skipped, "backpressure");
  const second = replaySubscriptionDeadLetter(dir, 1, ACK, 6000);
  assert.equal(second.exhausted, true);
  const bytes = readFileSync(join(dir, "event-subscriptions.json"), "utf8");
  const rejected = replaySubscriptionDeadLetter(dir, 1, ACK, 7000);
  assert.equal(rejected.exhausted, true);
  assert.equal(rejected.manualReviewRequired, true);
  assert.equal(readFileSync(join(dir, "event-subscriptions.json"), "utf8"), bytes);
  installRules(dir, [rule]);
  assert.equal(tasks(dir).length, 0);
});

test("paused/emergency modes block recovery without touching saved evidence", t => {
  const dir = fixture(t);
  installRules(dir, [rule]);
  const before = readFileSync(join(dir, "event-subscriptions.json"), "utf8");
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => replaySubscriptionDeadLetter(dir, 1, ACK, 5000), /emergency/);
  assert.equal(readFileSync(join(dir, "event-subscriptions.json"), "utf8"), before);
});

test("wrong or corrupted recovery evidence rejects subsequent reads", t => {
  const dir = fixture(t);
  replaySubscriptionDeadLetter(dir, 1, ACK, 5000);
  const file = join(dir, "event-subscriptions.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.deadLetters[0].recovery = {
    ...state.deadLetters[0].recovery, attempts: 0,
  };
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => subscriptionStatus(dir), /Invalid subscription recovery/);
  assert.throws(() => replaySubscriptionDeadLetter(dir, 1, ACK, 6000),
    /Invalid subscription recovery/);
});

test("verified backup preserves recovered dead-letter evidence", t => {
  const dir = fixture(t);
  installRules(dir, [rule]);
  replaySubscriptionDeadLetter(dir, 1, ACK, 5000);
  const target = mkdtempSync(join(tmpdir(), "eldritch-recovery-backup-"));
  t.after(() => rmSync(target, { force: true, recursive: true }));
  backup(target, dir);
  assert.equal(verifySnapshot(target).valid, true);
  assert.deepEqual(subscriptionStatus(target), subscriptionStatus(dir));
});

for (const phase of ["before", "after"]) {
  test(`SIGKILL ${phase} replay acknowledgement reuses one approved task`, t => {
    const dir = fixture(t);
    installRules(dir, [rule]);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const nativeRename = fs.renameSync;
      let count = 0;
      fs.renameSync = (from, to) => {
        const final = to.endsWith("/event-subscriptions.json") && ++count === 2;
        if (final && "${phase}" === "before") process.kill(process.pid, "SIGKILL");
        nativeRename(from, to);
        if (final) process.kill(process.pid, "SIGKILL");
      };
      syncBuiltinESMExports();
      const { replaySubscriptionDeadLetter } =
        await import("./event-subscriptions.mjs");
      replaySubscriptionDeadLetter(process.env.TEST_DATA, 1,
        "REPLAY_BEHAVIOR_DEAD_LETTER", 5000);
    `], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TEST_DATA: dir }, timeout: 10000,
    });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.equal(tasks(dir).length, 1);
    // The fixture lock belongs to a confirmed-dead process, so exercise
    // the existing 30-second stale owner recovery without sleeping.
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    if (phase === "before") {
      assert.equal(subscriptionStatus(dir).deadLetters[0].recovery.status, "claimed");
      assert.equal(replaySubscriptionDeadLetter(dir, 1, ACK, 34999).skipped, "backpressure");
      assert.equal(replaySubscriptionDeadLetter(dir, 1, ACK, 35000).recovered, true);
      assert.equal(subscriptionStatus(dir).deadLetters[0].recovery.attempts, 2);
    } else {
      assert.equal(subscriptionStatus(dir).deadLetters[0].recovery.status, "recovered");
      assert.equal(replaySubscriptionDeadLetter(dir, 1, ACK, 35000).alreadyRecovered, true);
    }
    assert.equal(tasks(dir).length, 1);
    assert.equal(tasks(dir)[0].state, "awaiting_approval");
    assert.equal(subscriptionStatus(dir).offset, 1);
  });
}
