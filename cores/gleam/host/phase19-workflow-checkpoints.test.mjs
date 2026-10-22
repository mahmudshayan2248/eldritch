// Phase 19: single-host workflow checkpoints, policy and crash consistency.
// All tests use disposable local data; no remote workers or deployment.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { executeWork } from "./mesh-work.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  stageResultWorkflow, stepResultWorkflow, provisionWorker, claimJob, finishJob,
  inspectResultWorkflow, listJobs, configureResultWorkflowPolicy,
  workflowContinuation, checkpointResultWorkflow, workflowCheckpointHistory,
  meshStatus,
} from "./mesh-state.mjs";

const T = 1_700_000_000_000;
const STAGE = "STAGE_VERIFIED_RESULT_WORKFLOW";
const STEP = "STEP_VERIFIED_RESULT_WORKFLOW";
const POLICY = "CONFIGURE_VERIFIED_WORKFLOW_POLICY";
const CHECKPOINT = "CHECKPOINT_VERIFIED_WORKFLOW";
const plan = (id = "phase19-evidence") => ({ id, nodes: [
  { id: "profile", type: "numeric_profile", input: { samples: [2, 6, 10, 18] } },
  { id: "derived", type: "numeric_profile", dependsOn: ["profile"],
    binding: { source: "profile", fields: ["min", "max", "mean"] } },
  { id: "final", type: "numeric_profile", dependsOn: ["derived"],
    binding: { source: "derived", fields: ["min", "max", "count"] } },
]});
const ledger = d => join(d, "mesh-state.json");
function fixture(t, id = "phase19-evidence") {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase19-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  stageResultWorkflow(dir, plan(id), STAGE, T);
  return dir;
}
function finish(dir, worker, descriptor, at) {
  const claim = claimJob(dir, worker, at).job;
  assert.ok(claim);
  assert.equal(claim.id, descriptor.jobId);
  const output = executeWork(claim.spec);
  assert.equal(finishJob(dir, worker, claim.id, claim.leaseId,
    claim.fence, output, at + 1).duplicate, false);
  return output;
}
function pause(d) { changeInterlock(d, "paused", "PAUSE_ELDRITCH"); }
function resume(d) { changeInterlock(d, "running", "RESUME_ELDRITCH"); }
function childRun(dir, code, extra = {}) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", code],
    { cwd: new URL(".", import.meta.url), timeout: 15000,
      env: { ...process.env, PHASE19_DIR: dir, ...extra } });
}

test("read-only continuation reconstructs existing durable workflow without writing", t => {
  const dir = fixture(t);
  const before = readFileSync(ledger(dir), "utf8");
  const report = workflowContinuation(dir, "phase19-evidence", T + 1);
  assert.equal(report.readOnly, true);
  assert.equal(report.executionPerformed, false);
  assert.equal(report.checkpoint, null);
  assert.equal(report.nextAction, "operator-step");
  assert.deepEqual(report.nextEligibleNodes, ["profile"]);
  assert.equal(report.automaticScheduler, false);
  assert.equal(readFileSync(ledger(dir), "utf8"), before);
  const reportAgain = workflowContinuation(dir, "phase19-evidence", T + 1);
  assert.deepEqual(reportAgain, report);
});

test("checkpoint records verified job output without exposing samples or worker credentials", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase19-worker", T);
  const first = stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 1);
  finish(dir, "phase19-worker", first.jobs[0], T + 2);
  const entry = checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 4);
  assert.equal(entry.recorded, true);
  assert.equal(entry.count, 1);
  assert.match(entry.checkpoint.hash, /^[a-f0-9]{64}$/);
  assert.equal(entry.checkpoint.launched, 1);
  assert.equal(entry.checkpoint.counts.done, 1);
  assert.equal(JSON.stringify(entry).includes('"samples"'), false);
  assert.equal(JSON.stringify(entry).includes("tokenHash"), false);
  const history = workflowCheckpointHistory(dir, "phase19-evidence");
  assert.equal(history.verified, true);
  assert.equal(history.readOnly, true);
  assert.equal(history.count, 1);
  assert.equal(history.latest.hash, entry.checkpoint.hash);
  const continuation = workflowContinuation(dir, "phase19-evidence", T + 5);
  assert.equal(continuation.checkpoint.hash, entry.checkpoint.hash);
  assert.deepEqual(continuation.nextEligibleNodes, ["derived"]);
  assert.equal(continuation.nextAction, "operator-step");
});

test("checkpoint while emergency-stopped preserves evidence without authorizing new work", t => {
  const dir = fixture(t);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => stepResultWorkflow(dir, "phase19-evidence", STEP, 2, T + 3),
    /emergency/);
  const stateBefore = inspectResultWorkflow(dir, "phase19-evidence", T + 3);
  const saved = checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 4);
  assert.equal(saved.noExecution, true);
  assert.equal(saved.checkpoint.counts.ready, 1);
  const stateAfter = inspectResultWorkflow(dir, "phase19-evidence", T + 5);
  assert.deepEqual(stateAfter.counts, stateBefore.counts);
  assert.equal(meshStatus(dir).counts.pending, 0);
});

test("policy requires paused operator state and cannot exclude already dispatched work", t => {
  const dir = fixture(t);
  assert.throws(() => configureResultWorkflowPolicy(dir, "phase19-evidence", 2, 60000, POLICY, T + 1), /Pause/);
  pause(dir);
  assert.throws(() => configureResultWorkflowPolicy(dir, "phase19-evidence", 2, 60000, "BAD", T + 1), /Explicit/);
  assert.throws(() => configureResultWorkflowPolicy(dir, "phase19-evidence", 0, 60000, POLICY, T + 1), /maxJobs/);
  assert.throws(() => configureResultWorkflowPolicy(dir, "phase19-evidence", 2, 4000000, POLICY, T + 1), /interval/);
  const policy = configureResultWorkflowPolicy(dir, "phase19-evidence", 2, 60000, POLICY, T + 2);
  assert.equal(policy.maxJobs, 2);
  assert.equal(policy.minIntervalMs, 60000);
  assert.throws(() => stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 3), /paused/);
  resume(dir);
  const first = stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 4);
  assert.equal(first.dispatched, 1);
  pause(dir);
  assert.throws(() => configureResultWorkflowPolicy(dir, "phase19-evidence", 0, 0, POLICY, T + 5), /maxJobs/);
  resume(dir);
  assert.equal(workflowContinuation(dir, "phase19-evidence", T + 5).policy.maxJobs, 2);
});

test("durable policy enforces cooldown, total cap and forbids clock rollback after process restart", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase19-worker", T);
  pause(dir);
  configureResultWorkflowPolicy(dir, "phase19-evidence", 2, 60_000, POLICY, T + 1);
  resume(dir);
  const first = stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 2);
  finish(dir, "phase19-worker", first.jobs[0], T + 3);
  let waiting = workflowContinuation(dir, "phase19-evidence", T + 5);
  assert.equal(waiting.nextAction, "policy-cooldown");
  assert.equal(waiting.policy.remainingBudget, 1);
  assert.equal(stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 5).reason, "policy-cooldown");
  assert.throws(() => stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 1), /backwards/);
  const second = stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 60_002);
  assert.equal(second.dispatched, 1);
  finish(dir, "phase19-worker", second.jobs[0], T + 60_003);
  waiting = workflowContinuation(dir, "phase19-evidence", T + 120_010);
  assert.equal(waiting.nextAction, "policy-total-budget-exhausted");
  assert.equal(waiting.policy.remainingBudget, 0);
  assert.equal(stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 120_010).dispatched, 0);
  assert.equal(listJobs(dir).length, 2);
  const run = childRun(dir, [
    'import {workflowContinuation} from "./mesh-state.mjs";',
    'console.log(JSON.stringify(workflowContinuation(process.env.PHASE19_DIR,',
    '"phase19-evidence",1700000120010)));',
  ].join("\n"));
  assert.equal(run.status, 0, run.stderr.toString());
  assert.equal(JSON.parse(run.stdout.toString()).policy.remainingBudget, 0);
});

test("monotonic checkpoint chain includes different workflows and bounds duplicate timestamps", t => {
  const dir = fixture(t);
  stageResultWorkflow(dir, plan("phase19-second"), STAGE, T + 1);
  const first = checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 2);
  assert.throws(() => checkpointResultWorkflow(dir, "phase19-second", CHECKPOINT, T + 2), /strictly increase/);
  const second = checkpointResultWorkflow(dir, "phase19-second", CHECKPOINT, T + 3);
  assert.equal(second.checkpoint.previous, first.checkpoint.hash);
  assert.equal(workflowCheckpointHistory(dir, "phase19-evidence").count, 1);
  assert.equal(workflowCheckpointHistory(dir, "phase19-second").count, 1);
  assert.throws(() => workflowCheckpointHistory(dir, "phase19-second", 65), /limit/);
});

test("checkpoint byte changes, audit unlink and required ledger deletion fail closed", t => {
  const dir = fixture(t);
  checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 1);
  const file = ledger(dir), original = readFileSync(file, "utf8");
  for (const mutate of [
    d => { d.phase19Checkpoints[0].launched = 3; },
    d => { d.phase19Checkpoints[0].hash = "0".repeat(64); },
    d => { delete d.phase19Checkpoints; },
    d => { d.phase19Checkpoints[0].workflowId = "phase19-other"; },
  ]) {
    const value = JSON.parse(original); mutate(value);
    writeFileSync(file, JSON.stringify(value));
    assert.throws(() => workflowCheckpointHistory(dir, "phase19-evidence"),
      /Phase 19|checkpoint|integrity/);
  }
  writeFileSync(file, original);
  assert.equal(workflowCheckpointHistory(dir, "phase19-evidence").count, 1);
});

test("completed source-result tampering blocks recording a new checkpoint", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase19-worker", T);
  const first = stepResultWorkflow(dir, "phase19-evidence", STEP, 4, T + 1);
  finish(dir, "phase19-worker", first.jobs[0], T + 2);
  const file = ledger(dir), original = readFileSync(file, "utf8");
  const value = JSON.parse(original);
  value.jobs[0].result.mean = 99999;
  writeFileSync(file, JSON.stringify(value));
  assert.throws(() => checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 4),
    /result failed|deterministic verification/);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).phase19Checkpoints, undefined);
  writeFileSync(file, original);
});

for (const stage of ["before", "after"]) {
  test("SIGKILL " + stage + " mesh checkpoint rename commits all-or-nothing evidence", t => {
    const dir = fixture(t);
    const script = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const prior = fs.renameSync;',
      'fs.renameSync = (a,b) => {',
      ' if (String(b).endsWith("/mesh-state.json") && process.env.CRASH_POINT==="before")',
      '  process.kill(process.pid,"SIGKILL");',
      ' prior(a,b);',
      ' if (String(b).endsWith("/mesh-state.json") && process.env.CRASH_POINT==="after")',
      '  process.kill(process.pid,"SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const {checkpointResultWorkflow} = await import("./mesh-state.mjs");',
      'checkpointResultWorkflow(process.env.PHASE19_DIR,"phase19-evidence",',
      '"CHECKPOINT_VERIFIED_WORKFLOW",1700000000001);',
    ].join("\n");
    const proc = childRun(dir, script, { CRASH_POINT: stage });
    assert.equal(proc.signal, "SIGKILL", proc.stderr.toString());
    const expected = stage === "before" ? 0 : 1;
    assert.equal(workflowCheckpointHistory(dir, "phase19-evidence").count, expected);
    const stale = new Date(Date.now() - 31_000);
    utimesSync(join(dir, "runtime.lock"), stale, stale);
    checkpointResultWorkflow(dir, "phase19-evidence", CHECKPOINT, T + 2);
    assert.equal(workflowCheckpointHistory(dir, "phase19-evidence").count, expected + 1);
    assert.equal(meshStatus(dir).counts.pending, 0);
  });
}

test("CLI continuation, policy, checkpoint and history commands are operator-scoped", t => {
  const dir = fixture(t);
  const cli = args => spawnSync(process.execPath,
    ["host/cli.mjs", "mesh", "workflow", ...args], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: dir },
      timeout: 12000,
    });
  const before = readFileSync(ledger(dir), "utf8");
  const view = cli(["continuation", "phase19-evidence"]);
  assert.equal(view.status, 0, view.stderr.toString());
  assert.equal(JSON.parse(view.stdout.toString()).executionPerformed, false);
  assert.equal(readFileSync(ledger(dir), "utf8"), before);
  pause(dir);
  const policy = cli(["policy", "phase19-evidence", "2", "60000", POLICY]);
  assert.equal(policy.status, 0, policy.stderr.toString());
  const checkpoint = cli(["checkpoint", "phase19-evidence", CHECKPOINT]);
  assert.equal(checkpoint.status, 0, checkpoint.stderr.toString());
  const history = cli(["history", "phase19-evidence", "8"]);
  assert.equal(history.status, 0, history.stderr.toString());
  assert.equal(JSON.parse(history.stdout.toString()).count, 1);
});
