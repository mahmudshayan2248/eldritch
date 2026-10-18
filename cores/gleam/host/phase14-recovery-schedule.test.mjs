// Phase 14: explicit opt-in recovery cadence and bounded operational history.
// Fully disposable single-coordinator fixtures: never touch live workers.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { birth, backup } from "./runtime.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { readMeshHealthHistory, recordMeshHealth } from "./mesh-health-history.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  configureRecoverySchedule, recoveryScheduleStatus, planScheduledRecovery,
  runScheduledRecovery, provisionWorker, submitJob, claimJob, finishJob,
  listJobs, meshStatus,
} from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";
const T = 1_700_000_000_000;
const CONFIG_ACK = "CONFIGURE_MESH_RECOVERY_SCHEDULE";
const TICK_ACK = "RUN_SCHEDULED_MESH_RECOVERY";
const HEALTH_ACK = "RECORD_MESH_HEALTH";
const spec = { type: "numeric_profile", samples: [2, 5, 9] };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase14-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}
function pause(dir) { changeInterlock(dir, "paused", "PAUSE_ELDRITCH"); }
function resume(dir) { changeInterlock(dir, "running", "RESUME_ELDRITCH"); }
function configure(dir, enabled = true, interval = 60_000, max = 1) {
  pause(dir);
  const result = configureRecoverySchedule(dir, enabled, interval, max, CONFIG_ACK, T);
  resume(dir);
  return result;
}

test("schedule disabled by default; invalid acknowledgements and unsafe configuration fail closed", t => {
  const dir = fixture(t);
  assert.deepEqual(recoveryScheduleStatus(dir), { configured: false, enabled: false });
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T), /disabled/);
  assert.throws(() => configureRecoverySchedule(dir, true, 60_000, 1, CONFIG_ACK, T), /Pause/);
  pause(dir);
  assert.throws(() => configureRecoverySchedule(dir, true, 60_000, 1, "wrong", T), /Explicit/);
  assert.throws(() => configureRecoverySchedule(dir, true, 1000, 1, CONFIG_ACK, T), /60000/);
  assert.throws(() => configureRecoverySchedule(dir, true, 60_000, 9, CONFIG_ACK, T), /1–8/);
  const policy = configureRecoverySchedule(dir, true, 60_000, 2, CONFIG_ACK, T);
  assert.equal(policy.enabled, true);
  assert.equal(policy.maxPerRun, 2);
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T), /paused/);
  resume(dir);
  assert.throws(() => runScheduledRecovery(dir, "wrong", T), /Explicit/);
});

test("scheduled recovery releases at most configured leases and enforces durable cooldown", t => {
  const dir = fixture(t);
  const first = provisionWorker(dir, "phase14-first", T);
  provisionWorker(dir, "phase14-second", T);
  submitJob(dir, spec, "phase14:one", T + 1);
  submitJob(dir, spec, "phase14:two", T + 1);
  const a = claimJob(dir, "phase14-first", T + 2).job;
  const b = claimJob(dir, "phase14-second", T + 3).job;
  assert.notEqual(a.id, b.id);
  configure(dir, true, 60_000, 1);
  const at = Math.max(a.expiresAt, b.expiresAt);
  const before = readFileSync(join(dir, "mesh-state.json"), "utf8");
  const plan = planScheduledRecovery(dir, at);
  assert.equal(plan.readOnly, true);
  assert.equal(plan.totalExpired, 2);
  assert.equal(plan.wouldReclaim, 1);
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), before);
  const firstTick = runScheduledRecovery(dir, TICK_ACK, at);
  assert.equal(firstTick.recovered, 1);
  assert.equal(firstTick.remainingExpired, 1);
  assert.equal(listJobs(dir).filter(j => j.state === "pending").length, 1);
  const cool = runScheduledRecovery(dir, TICK_ACK, at + 1);
  assert.equal(cool.skipped, true);
  assert.equal(cool.reason, "cooldown");
  assert.equal(planScheduledRecovery(dir, at + 1).wouldReclaim, 0);
  const secondTick = runScheduledRecovery(dir, TICK_ACK, at + 60_000);
  assert.equal(secondTick.recovered, 1);
  assert.equal(secondTick.remainingExpired, 0);
  assert.equal(listJobs(dir).filter(j => j.state === "pending").length, 2);
  assert.equal(listJobs(dir).every(j => j.attempts === 1), true);
  assert.equal(meshStatus(dir).counts.done, 0);
  assert.equal(recoveryScheduleStatus(dir).runs, 2);
  assert.equal(recoveryScheduleStatus(dir).recovered, 2);
  assert.throws(() => finishJob(dir, "phase14-first", a.id, a.leaseId,
    a.fence, executeWork(spec), at + 60_001), /Stale/);
  assert.equal(typeof first.token, "string");
});

test("an operator stop blocks ticking and clock rollback cannot evade cooldown", t => {
  const dir = fixture(t);
  configure(dir);
  assert.equal(runScheduledRecovery(dir, TICK_ACK, T + 10).recovered, 0);
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T + 9), /clock moved backwards/);
  pause(dir);
  assert.equal(planScheduledRecovery(dir, T + 70_000).due, false);
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T + 70_000), /paused/);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T + 70_000), /emergency/);
  assert.equal(recoveryScheduleStatus(dir).runs, 1);
});

test("disabled recovery policy survives restarts and cannot run under a fresh process", t => {
  const dir = fixture(t);
  configure(dir, false, 300_000, 2);
  const child = spawnSync(process.execPath,
    ["--input-type=module", "-e", [
      'import { recoveryScheduleStatus, planScheduledRecovery } from "./mesh-state.mjs";',
      'console.log(JSON.stringify({ policy: recoveryScheduleStatus(process.env.TEST_DATA),',
      '  plan: planScheduledRecovery(process.env.TEST_DATA, 1700000100000) }));',
    ].join("\n")], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TEST_DATA: dir }, timeout: 10000,
    });
  assert.equal(child.status, 0, child.stderr.toString());
  const recovered = JSON.parse(child.stdout.toString());
  assert.equal(recovered.policy.enabled, false);
  assert.equal(recovered.plan.wouldReclaim, 0);
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T + 100_000), /disabled/);
});

test("opt-in health history is identity-bound, hash chained, and included in verified backups", t => {
  const dir = fixture(t);
  const file = join(dir, "mesh-health-history.json");
  assert.equal(readMeshHealthHistory(dir).present, false);
  assert.throws(() => recordMeshHealth(dir, "wrong", T), /Explicit/);
  assert.equal(existsSync(file), false);
  provisionWorker(dir, "health-history-worker", T);
  const first = recordMeshHealth(dir, HEALTH_ACK, T);
  assert.equal(first.total, 1);
  assert.equal(first.entry.condition, "healthy");
  assert.throws(() => recordMeshHealth(dir, HEALTH_ACK, T), /monotonic/);
  const second = recordMeshHealth(dir, HEALTH_ACK, T + 100_000);
  assert.equal(second.total, 2);
  assert.equal(second.entry.condition, "healthy");
  const history = readMeshHealthHistory(dir);
  assert.equal(history.entries.length, 2);
  assert.equal(history.entries[1].previous, history.entries[0].hash);
  assert.equal(JSON.stringify(history).includes("tokenHash"), false);

  const target = mkdtempSync(join(tmpdir(), "eldritch-phase14-backup-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  backup(target, dir);
  assert.equal(verifySnapshot(target).valid, true);
  assert.deepEqual(readMeshHealthHistory(target).entries, history.entries);

  const forged = JSON.parse(readFileSync(file, "utf8"));
  forged.entries[0].condition = "critical";
  writeFileSync(file, JSON.stringify(forged));
  assert.throws(() => readMeshHealthHistory(dir), /integrity mismatch/);
  assert.throws(() => recordMeshHealth(dir, HEALTH_ACK, T + 200_000), /integrity mismatch/);
});

test("tampered schedule cannot authorize bounded recovery or produce a plan", t => {
  const dir = fixture(t);
  configure(dir);
  const path = join(dir, "mesh-state.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  state.recoverySchedule.maxPerRun = 256;
  writeFileSync(path, JSON.stringify(state));
  assert.throws(() => planScheduledRecovery(dir, T + 70_000), /schedule invalid/);
  assert.throws(() => runScheduledRecovery(dir, TICK_ACK, T + 70_000), /schedule invalid/);
});

test("CLI recovery plan and health history inspection are non-mutating", t => {
  const dir = fixture(t);
  const before = readFileSync(join(dir, "identity.json"), "utf8");
  for (const args of [["mesh", "recovery", "plan"], ["mesh", "health-history"]]) {
    const child = spawnSync(process.execPath, ["host/cli.mjs", ...args], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: dir }, timeout: 10000,
    });
    assert.equal(child.status, 0, child.stderr.toString());
    assert.equal(JSON.parse(child.stdout.toString()).readOnly === true ||
      args[1] === "health-history", true);
  }
  assert.equal(readFileSync(join(dir, "identity.json"), "utf8"), before);
});
