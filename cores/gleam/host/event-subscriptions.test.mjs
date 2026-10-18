import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync, unlinkSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { installRules, tasks } from "./behavior-runtime.mjs";
import { dispatchBehaviorEvent, subscriptionStatus } from "./event-subscriptions.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";

const rule = { id: "summarize", on: "discovery", action: "summarize", priority: 10,
  cost: 1, dependsOn: [], approval: true };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-subscription-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir); installRules(dir, [rule]); recordSignal("discovery", 1, { directory: dir });
  return dir;
}

test("competing consumer processes cannot create duplicate behavior tasks", async t => {
  const dir = fixture(t);
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { dispatchBehaviorEvent } from './event-subscriptions.mjs';
      for (let i = 0; i < 100; i++) {
        try { console.log(JSON.stringify(dispatchBehaviorEvent(process.env.TEST_DATA, 1000))); break; }
        catch (error) {
          if (!/lock/i.test(error.message) || i === 99) throw error;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    const deadline = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Consumer deadline exceeded")); }, 10000);
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    child.once("error", error => { clearTimeout(deadline); reject(error); });
    child.once("close", code => {
      clearTimeout(deadline);
      if (code !== 0) reject(Error(errors));
      else { try { resolve(JSON.parse(output)); } catch (error) { reject(error); } }
    });
  });
  const results = await Promise.all([run(), run()]);
  assert.equal(results.filter(result => result.acknowledged).length, 1);
  assert.equal(tasks(dir).length, 1);
  assert.equal(subscriptionStatus(dir).offset, 1);
});

test("persistent consumer offsets preserve approval, replay and backup continuity", t => {
  const dir = fixture(t);
  const copy = mkdtempSync(join(tmpdir(), "eldritch-subscription-backup-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  assert.equal(dispatchBehaviorEvent(dir).acknowledged, true);
  assert.equal(dispatchBehaviorEvent(dir).skipped, "caught-up");
  assert.equal(tasks(dir).length, 1);
  assert.equal(tasks(dir)[0].state, "awaiting_approval");
  backup(copy, dir);
  assert.equal(verifySnapshot(copy).valid, true);
  assert.deepEqual(subscriptionStatus(copy), subscriptionStatus(dir));
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => dispatchBehaviorEvent(dir), /emergency/);
  unlinkSync(join(dir, "event-subscriptions.json"));
  assert.throws(() => subscriptionStatus(dir), /missing/);
});

test("consumer retries enforce exact backoff and dead-letter poison events", t => {
  const dir = fixture(t);
  assert.throws(() => dispatchBehaviorEvent(dir, Number.MAX_SAFE_INTEGER), /Invalid/);
  writeFileSync(join(dir, "behavior-rules.json"), 'null');
  assert.equal(dispatchBehaviorEvent(dir, 1000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 1999).skipped, "backpressure");
  assert.equal(dispatchBehaviorEvent(dir, 2000).failed, true);
  assert.equal(dispatchBehaviorEvent(dir, 3999).skipped, "backpressure");
  assert.equal(dispatchBehaviorEvent(dir, 4000).deadLettered, true);
  assert.equal(subscriptionStatus(dir).offset, 1);
  assert.equal(subscriptionStatus(dir).deadLetters[0].attempts, 3);
  installRules(dir, [rule]);
  recordSignal("discovery", 2, { directory: dir });
  assert.equal(dispatchBehaviorEvent(dir, 4001).acknowledged, true);
  assert.deepEqual(tasks(dir).map(row => row.eventSeq), [2]);
});

for (const phase of ["before", "after"]) {
  test(`consumer SIGKILL ${phase} acknowledgement rename replays task idempotently`, t => {
    const dir = fixture(t);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      let writes = 0;
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        const ack = to.endsWith('/event-subscriptions.json') && ++writes === 2;
        if (ack && '${phase}' === 'before') process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (ack) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { dispatchBehaviorEvent } = await import('./event-subscriptions.mjs');
      dispatchBehaviorEvent(process.env.TEST_DATA, 1000);
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, timeout: 10000 });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.equal(tasks(dir).length, 1);
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    if (phase === "before") assert.equal(dispatchBehaviorEvent(dir, 30999).skipped, "backpressure");
    dispatchBehaviorEvent(dir, 31000);
    assert.equal(tasks(dir).length, 1);
    assert.equal(subscriptionStatus(dir).offset, 1);
    const state = JSON.parse(readFileSync(join(dir, "event-subscriptions.json")));
    state.fingerprint = "0".repeat(64);
    writeFileSync(join(dir, "event-subscriptions.json"), JSON.stringify(state));
    assert.throws(() => subscriptionStatus(dir), /integrity/);
  });
}
