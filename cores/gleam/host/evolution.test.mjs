import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EVALUATOR_VERSION, DATASET_HASH, validateGenome, initialGenome,
  mutateGenome, evaluateGenome, acceptance, explore, fingerprintGenome,
} from "./evolution-lab.mjs";
import {
  activeConfig, labStatus, listExperiments, experimentDetail,
  runExperiment, verifyExperiment, stageExperiment, shadowExperiment,
  cancelExperiment, approveExperiment,
  promoteExperiment, rollbackConfig, auditTrail,
} from "./evolution-control.mjs";
import { birth, backup, status } from "./runtime.mjs";
import {
  registerSource, setSourceEnabled, listSources,
} from "./perception.mjs";
import { cycle } from "./cycle.mjs";
import { installRules } from "./behavior-runtime.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-lab-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}

test("typed Gleam mutation is bounded, deterministic, and code-free", () => {
  const initial = initialGenome();
  assert.equal(initial.observationMs, 600_000);
  assert.equal(initial.anomalyThreshold, 80);
  assert.equal(initial.attentionBudget, 20);
  assert.deepEqual(mutateGenome(initial, 1234), mutateGenome(initial, 1234));
  assert.equal(Object.keys(mutateGenome(initial, 1234)).length, 3);
  assert.notEqual(fingerprintGenome(initial), fingerprintGenome(mutateGenome(initial, 1234)));
  assert.throws(() => mutateGenome(initial, -1), /seed/i);
  assert.throws(() => mutateGenome(initial, 1_000_000_001), /seed/i);
  assert.throws(() => validateGenome({ ...initial, executable: "rm -rf /" }), /fields/i);
  assert.throws(() => validateGenome({ ...initial, observationMs: 1000 }), /bounds/i);
  assert.throws(() => validateGenome({ ...initial, anomalyThreshold: 0 }), /bounds/i);
  assert.throws(() => validateGenome({ ...initial, attentionBudget: 999 }), /bounds/i);
});

test("fixed synthetic scenarios replay exactly and enforce held-out gates", () => {
  const parent = initialGenome();
  const a = evaluateGenome(parent);
  const b = evaluateGenome(parent);
  assert.deepEqual(a, b);
  assert.equal(a.evaluator, EVALUATOR_VERSION);
  assert.equal(a.datasetHash, DATASET_HASH);
  assert.equal(acceptance(a, b).accepted, false);
  const first = explore(parent, 13, 16);
  const second = explore(parent, 13, 16);
  assert.deepEqual(first, second);
  assert.equal(first.baseline.datasetHash, DATASET_HASH);
  assert.ok(first.candidates.length <= 16);
  assert.ok(first.best, "Expected at least one safe improvement in synthetic fixtures");
  assert.equal(first.best.gate.accepted, true);
  assert.ok(first.best.gate.trainingGain > 0);
  assert.ok(first.best.gate.holdoutGain >= 0);
  assert.throws(() => explore(parent, 1, 17), /bounded limits/i);
});

test("experiments are persistent and duplicate requests are idempotent", (t) => {
  const dir = fixture(t);
  const initial = activeConfig(dir);
  assert.equal(initial.revision, 0);
  const proposed = runExperiment(dir, 13, 16);
  assert.equal(proposed.state, "proposed");
  assert.deepEqual(runExperiment(dir, 13, 16), proposed);
  assert.equal(listExperiments(dir).length, 1);
  assert.deepEqual(experimentDetail(dir, proposed.id), proposed);
  assert.equal(verifyExperiment(dir, proposed.id).reproducible, true);
  assert.deepEqual(activeConfig(dir), initial);
  assert.equal(labStatus(dir).experimentCount, 1);
  assert.equal(auditTrail(dir).length, 1);
  assert.throws(() => stageExperiment(dir, "not-an-id"), /ID/i);
});

test("staging, explicit approval, promotion and rollback are enforced", (t) => {
  const dir = fixture(t);
  const original = activeConfig(dir);
  const exp = runExperiment(dir, 13, 16);
  assert.throws(() => approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION"),
    /shadow/i);
  assert.throws(() => promoteExperiment(dir, exp.id, "PROMOTE_NOW"),
    /approved/i);
  const stage = stageExperiment(dir, exp.id);
  assert.equal(stage.activeUnchanged, true);
  assert.deepEqual(activeConfig(dir), original);
  assert.throws(() => stageExperiment(dir, exp.id), /proposed|staged/i);
  assert.throws(() => approveExperiment(dir, exp.id, "yes"), /acknowledgement/i);
  assert.throws(() => approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION"), /shadow/i);
  const shadow = shadowExperiment(dir, exp.id);
  assert.equal(shadow.activeUnchanged, true);
  assert.equal(shadow.report.estimated, true);
  assert.equal(shadow.report.accepted, true);
  const approved = approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION");
  assert.equal(approved.activeUnchanged, true);
  assert.deepEqual(activeConfig(dir), original);
  assert.throws(() => promoteExperiment(dir, exp.id, "yes"), /acknowledgement/i);
  const promoted = promoteExperiment(dir, exp.id, "PROMOTE_NOW");
  assert.equal(promoted.active.revision, 1);
  assert.equal(promoted.active.fingerprint, exp.bestFingerprint);
  assert.equal(labStatus(dir).rollbackDepth, 1);
  assert.notDeepEqual(promoted.active.genome, original.genome);
  assert.throws(() => promoteExperiment(dir, exp.id, "PROMOTE_NOW"), /approved/i);
  assert.throws(() => rollbackConfig(dir, "maybe"), /acknowledgement/i);
  const rollback = rollbackConfig(dir, "ROLLBACK_NOW");
  assert.equal(rollback.active.revision, 2);
  assert.equal(rollback.active.fingerprint, original.fingerprint);
  assert.equal(rollback.rollbackDepth, 0);
  assert.throws(() => rollbackConfig(dir, "ROLLBACK_NOW"), /previous/i);
  assert.deepEqual(auditTrail(dir).map((e) => e.operation), [
    "experiment", "stage", "shadow", "approve", "promote", "rollback",
  ]);
  assert.equal(verifyExperiment(dir, exp.id).reproducible, true);
});

test("stale baseline blocks staged or approved promotion", (t) => {
  const dir = fixture(t);
  const a = runExperiment(dir, 13, 16);
  const b = runExperiment(dir, 29, 16);
  assert.equal(b.state, "proposed");
  stageExperiment(dir, a.id);
  shadowExperiment(dir, a.id);
  approveExperiment(dir, a.id, "I_APPROVE_PROMOTION");
  promoteExperiment(dir, a.id, "PROMOTE_NOW");
  assert.throws(() => stageExperiment(dir, b.id), /stale/i);
});

test("replay diverges if a persisted experiment is tampered", (t) => {
  const dir = fixture(t);
  const exp = runExperiment(dir, 13, 16);
  const file = join(dir, "evolution-control.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.experiments[0].simulation.baseline.training.score += 1000;
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => verifyExperiment(dir, exp.id), /diverged/i);
  assert.throws(() => stageExperiment(dir, exp.id), /diverged/i);
});

test("broken audit chain is detected before a mutation", (t) => {
  const dir = fixture(t);
  runExperiment(dir, 13, 16);
  const file = join(dir, "evolution-control.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.audit[0].operation = "forged";
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => labStatus(dir), /audit chain/i);
  assert.throws(() => runExperiment(dir, 14, 16), /audit chain/i);
});

test("approved configuration sets the safe perception interval floor", async (t) => {
  const dir = fixture(t);
  const entry = registerSource(
    dir, "Example", "https://example.org/feed.json", "jsonfeed", 300_000,
  );
  setSourceEnabled(dir, entry.id, true);
  const now = Date.now() + 5000;
  const result = await cycle({
    directory: dir, now,
    fetcher: async () => ({ modified: false, text: "" }),
  });
  assert.equal(result.observationIntervalFloorMs, 600_000);
  const due = listSources(dir)[0].nextDueMs;
  assert.equal(due, now + 600_000);
});

test("backup captures the complete evolution control state", (t) => {
  const dir = fixture(t);
  const dest = mkdtempSync(join(tmpdir(), "eldritch-lab-backup-"));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  runExperiment(dir, 13, 16);
  backup(dest, dir);
  assert.ok(existsSync(join(dest, "evolution-control.json")));
  assert.equal(labStatus(dest).experimentCount, 1);
  assert.equal(status(dest).identity, status(dir).identity);
});


test("workload changes invalidate approval until a new shadow forecast", (t) => {
  const dir = fixture(t);
  const exp = runExperiment(dir, 13, 16);
  stageExperiment(dir, exp.id);
  shadowExperiment(dir, exp.id);
  installRules(dir, [{
    id: "review", on: "discovery", action: "review",
    priority: 50, cost: 2, dependsOn: [], approval: true,
  }]);
  assert.throws(() => approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION"),
    /workload changed/i);
  shadowExperiment(dir, exp.id);
  approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION");
  installRules(dir, []);
  assert.throws(() => promoteExperiment(dir, exp.id, "PROMOTE_NOW"),
    /workload changed/i);
  const repeated = shadowExperiment(dir, exp.id);
  assert.equal(repeated.activeUnchanged, true);
  assert.equal(experimentDetail(dir, exp.id).approvedAt, null);
  assert.throws(() => promoteExperiment(dir, exp.id, "PROMOTE_NOW"), /approved/i);
  approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION");
  assert.equal(promoteExperiment(dir, exp.id, "PROMOTE_NOW").active.revision, 1);
});

test("cancellation disarms staging and never changes the active config", (t) => {
  const dir = fixture(t);
  const initial = activeConfig(dir);
  const exp = runExperiment(dir, 13, 16);
  stageExperiment(dir, exp.id);
  shadowExperiment(dir, exp.id);
  assert.equal(cancelExperiment(dir, exp.id).state, "cancelled");
  assert.deepEqual(activeConfig(dir), initial);
  assert.equal(labStatus(dir).staged, 0);
  assert.throws(() => approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION"),
    /shadow/i);
  assert.throws(() => cancelExperiment(dir, exp.id), /not cancellable/i);
});

test("the promoted observation floor is applied during actual due-source reservation", async (t) => {
  const dir = fixture(t);
  const exp = runExperiment(dir, 13, 16);
  stageExperiment(dir, exp.id);
  shadowExperiment(dir, exp.id);
  approveExperiment(dir, exp.id, "I_APPROVE_PROMOTION");
  const promoted = promoteExperiment(dir, exp.id, "PROMOTE_NOW").active;
  const src = registerSource(
    dir, "Test", "https://example.org/science.json", "jsonfeed", 300_000);
  setSourceEnabled(dir, src.id, true);
  const now = Date.now() + 1000;
  const result = await cycle({ directory: dir, now,
    fetcher: async () => ({ modified: false }) });
  assert.equal(result.observationIntervalFloorMs, promoted.genome.observationMs);
  assert.equal(listSources(dir)[0].nextDueMs,
    now + Math.max(300_000, promoted.genome.observationMs));
});
