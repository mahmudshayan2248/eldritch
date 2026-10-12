// Phase 4 local evolution control plane: staged, explicitly approved changes.
// One atomic state document ensures promotion/history/audit move together.
// The experiment lab only mutates whitelisted numbers, never code or permissions.
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { listSources } from "./perception.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { rules as activeRules, tasks as pendingTasks } from "./behavior-runtime.mjs";
import {
  initialGenome, validateGenome, fingerprintGenome,
  explore, evaluateGenome, acceptance, EVALUATOR_VERSION, DATASET_HASH,
} from "./evolution-lab.mjs";

const MAX_EXPERIMENTS = 32;
const MAX_AUDIT = 128;
const MAX_HISTORY = 32;
const idPattern = /^[0-9a-f]{24}$/;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const stateFile = (directory) => join(directory, "evolution-control.json");

function defaults() {
  const genome = initialGenome();
  return {
    schema: 1,
    active: {
      revision: 0,
      genome,
      fingerprint: fingerprintGenome(genome),
      promotedFrom: null,
      updatedAt: null,
    },
    experiments: [],
    history: [],
    audit: [],
  };
}

function checkActive(active) {
  if (!active || typeof active !== "object" ||
      !Number.isSafeInteger(active.revision) || active.revision < 0 ||
      active.revision > 1_000_000) {
    throw new Error("Evolution active revision is corrupt");
  }
  const genome = validateGenome(active.genome);
  if (active.fingerprint !== fingerprintGenome(genome)) {
    throw new Error("Evolution active genome fingerprint mismatch");
  }
  return active;
}

function checkAudit(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_AUDIT) {
    throw new Error("Evolution audit capacity/format invalid");
  }
  let previous = "0".repeat(64);
  for (const [index, event] of entries.entries()) {
    const { hash, ...body } = event;
    if (event.number !== index + 1 || event.previous !== previous ||
        typeof hash !== "string" ||
        sha256(JSON.stringify(body)) !== hash) {
      throw new Error("Evolution audit chain integrity mismatch");
    }
    previous = hash;
  }
}

function readState(directory) {
  const file = stateFile(directory);
  if (!existsSync(file)) return defaults();
  const state = readJsonFile(file, "Evolution control state");
  if (state?.schema !== 1 || !Array.isArray(state.experiments) ||
      state.experiments.length > MAX_EXPERIMENTS ||
      !Array.isArray(state.history) || state.history.length > MAX_HISTORY) {
    throw new Error("Unsupported evolution state schema or capacity");
  }
  checkActive(state.active);
  for (const snapshot of state.history) checkActive(snapshot);
  checkAudit(state.audit);
  return state;
}

function journal(state, operation, experimentId = null, details = null) {
  if (state.audit.length >= MAX_AUDIT) {
    throw new Error("Evolution audit is full; archive before changing configuration");
  }
  const previous = state.audit.at(-1)?.hash || "0".repeat(64);
  const body = {
    number: state.audit.length + 1,
    at: Date.now(),
    operation,
    experimentId,
    activeRevision: state.active.revision,
    details,
    previous,
  };
  state.audit.push({ ...body, hash: sha256(JSON.stringify(body)) });
}

function save(directory, state) {
  checkActive(state.active);
  checkAudit(state.audit);
  writeAtomicJSON(stateFile(directory), state);
}

function findExperiment(state, id) {
  if (typeof id !== "string" || !idPattern.test(id)) {
    throw new Error("Expected a 24-character experiment ID");
  }
  const item = state.experiments.find((exp) => exp.id === id);
  if (!item) throw new Error("Experiment not found");
  return item;
}

function rebuildExperiment(experiment) {
  if (experiment.evaluator !== EVALUATOR_VERSION ||
      experiment.datasetHash !== DATASET_HASH) {
    throw new Error("Experiment evaluator/dataset version is no longer available");
  }
  const regenerated = explore(experiment.baseGenome, experiment.seed, experiment.count);
  if (JSON.stringify(regenerated) !== JSON.stringify(experiment.simulation)) {
    throw new Error("Experiment replay diverged; promotion blocked");
  }
  return regenerated;
}

function freshBase(state, experiment) {
  if (state.active.revision !== experiment.baseRevision ||
      state.active.fingerprint !== experiment.baseFingerprint) {
    throw new Error("Experiment baseline is stale; rerun the experiment");
  }
}

function deploymentContext(directory) {
  const sources = listSources(directory).filter((s) => s.enabled)
    .map((s) => ({ id: s.id, intervalMs: s.intervalMs }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const ruleSet = activeRules(directory);
  const taskCount = pendingTasks(directory).length;
  return { sources, rules: ruleSet, taskCount,
    fingerprint: sha256(JSON.stringify({ sources, rules: ruleSet, taskCount })) };
}

// Shadow execution is a READ-ONLY resource forecast, not an actual field trial.
function forecast(directory, baseline, candidate) {
  const context = deploymentContext(directory);
  const perDay = (genome) => context.sources.reduce((sum, s) =>
    sum + Math.ceil(86_400_000 / Math.max(s.intervalMs, genome.observationMs)), 0);
  const baselineRequests = perDay(baseline);
  const candidateRequests = perDay(candidate);
  const ratio = baselineRequests === 0 ? 1 : candidateRequests / baselineRequests;
  const bounded =
    candidateRequests <= 10_000 && ratio <= 1.1 &&
    candidate.attentionBudget <= 100;
  return {
    contextFingerprint: context.fingerprint,
    enabledSources: context.sources.length,
    ruleCount: context.rules.length,
    queuedTasks: context.taskCount,
    baselineEstimatedDailyRequests: baselineRequests,
    candidateEstimatedDailyRequests: candidateRequests,
    requestIncreaseRatio: Math.round(ratio * 1000) / 1000,
    candidateTaskBudget: candidate.attentionBudget,
    accepted: bounded,
    estimated: true,
  };
}

function requireFreshShadow(directory, experiment) {
  const report = experiment.shadowReport;
  if (!report?.accepted || report.estimated !== true) {
    throw new Error("Passing shadow forecast is required before approval");
  }
  if (experiment.shadowedAt === null ||
      Date.now() - experiment.shadowedAt > 86_400_000 ||
      Date.now() < experiment.shadowedAt) {
    throw new Error("Shadow forecast expired; rerun on current configuration");
  }
  if (report.contextFingerprint !== deploymentContext(directory).fingerprint) {
    throw new Error("Workload changed since shadow forecast; rerun experiment");
  }
}

function eligible(state, experiment) {
  freshBase(state, experiment);
  const regenerated = rebuildExperiment(experiment);
  if (!regenerated.best || !experiment.bestFingerprint ||
      regenerated.best.fingerprint !== experiment.bestFingerprint ||
      !acceptance(regenerated.baseline, regenerated.best.evaluation).accepted) {
    throw new Error("Experiment failed current promotion gates");
  }
  return regenerated.best;
}

export function activeConfig(directory = dataDirectory()) {
  return readState(directory).active;
}

export function labStatus(directory = dataDirectory()) {
  const state = readState(directory);
  return {
    active: state.active,
    experimentCount: state.experiments.length,
    proposed: state.experiments.filter((item) => item.state === "proposed").length,
    staged: state.experiments.filter((item) =>
      ["staged", "shadowed", "approved"].includes(item.state)).length,
    rollbackDepth: state.history.length,
    auditCount: state.audit.length,
    evaluator: EVALUATOR_VERSION,
    datasetHash: DATASET_HASH,
  };
}

export function listExperiments(directory = dataDirectory()) {
  return readState(directory).experiments.map((e) => ({
    id: e.id, seed: e.seed, count: e.count, state: e.state,
    createdAt: e.createdAt, baseRevision: e.baseRevision,
    bestFingerprint: e.bestFingerprint,
    trainingGain: e.simulation.best?.gate.trainingGain ?? null,
    holdoutGain: e.simulation.best?.gate.holdoutGain ?? null,
  }));
}

export function experimentDetail(directory, id) {
  return findExperiment(readState(directory), id);
}

export function runExperiment(directory, seed, count = 8) {
  return withExclusive(directory, () => {
    assertRunning(directory, "runExperiment");
    const state = readState(directory);
    const baseline = state.active;
    const simulation = explore(baseline.genome, seed, count);
    const id = sha256(JSON.stringify({
      evaluator: EVALUATOR_VERSION,
      datasetHash: DATASET_HASH,
      baseRevision: baseline.revision,
      baseFingerprint: baseline.fingerprint,
      seed,
      count,
    })).slice(0, 24);
    const previous = state.experiments.find((e) => e.id === id);
    if (previous) return previous;
    if (state.experiments.length >= MAX_EXPERIMENTS) {
      throw new Error("Evolution experiment limit reached: archive required");
    }
    const exp = {
      id, createdAt: Date.now(), seed, count,
      evaluator: EVALUATOR_VERSION, datasetHash: DATASET_HASH,
      baseRevision: baseline.revision, baseFingerprint: baseline.fingerprint,
      baseGenome: baseline.genome,
      bestFingerprint: simulation.best?.fingerprint ?? null,
      state: simulation.best ? "proposed" : "rejected",
      simulation,
      stagedAt: null, shadowedAt: null, shadowReport: null,
      approvedAt: null, promotedAt: null,
    };
    state.experiments.push(exp);
    journal(state, "experiment", id, {
      seed, count, bestFingerprint: exp.bestFingerprint,
      passed: Boolean(simulation.best),
    });
    save(directory, state);
    return exp;
  });
}

export function verifyExperiment(directory, id) {
  const item = findExperiment(readState(directory), id);
  const regenerated = rebuildExperiment(item);
  return {
    id, reproducible: true, evaluator: EVALUATOR_VERSION,
    baselineFingerprint: item.baseFingerprint,
    bestFingerprint: regenerated.best?.fingerprint ?? null,
    bestAccepted: Boolean(regenerated.best),
  };
}

export function stageExperiment(directory, id) {
  return withExclusive(directory, () => {
    assertRunning(directory, "stageExperiment");
    const state = readState(directory);
    const item = findExperiment(state, id);
    if (item.state !== "proposed") throw new Error("Only proposed experiments may be staged");
    if (state.experiments.some((e) => ["staged", "shadowed", "approved"].includes(e.state))) {
      throw new Error("A different experiment is already staged");
    }
    const best = eligible(state, item);
    item.state = "staged";
    item.stagedAt = Date.now();
    journal(state, "stage", id, { candidate: best.fingerprint });
    save(directory, state);
    return { id, state: item.state, activeUnchanged: true, candidate: best.genome };
  });
}

export function shadowExperiment(directory, id) {
  return withExclusive(directory, () => {
    assertRunning(directory, "shadowExperiment");
    const state = readState(directory);
    const item = findExperiment(state, id);
    if (!["staged", "shadowed", "approved"].includes(item.state)) {
      throw new Error("Stage the experiment before shadow evaluation");
    }
    const best = eligible(state, item);
    const report = forecast(directory, state.active.genome, best.genome);
    if (!report.accepted) throw new Error("Shadow forecast exceeded resource limits");
    item.state = "shadowed";
    item.approvedAt = null;
    item.shadowedAt = Date.now();
    item.shadowReport = report;
    journal(state, "shadow", id, {
      baselineEstimatedDailyRequests: report.baselineEstimatedDailyRequests,
      candidateEstimatedDailyRequests: report.candidateEstimatedDailyRequests,
      contextFingerprint: report.contextFingerprint,
    });
    save(directory, state);
    return { id, state: item.state, activeUnchanged: true, report };
  });
}

export function cancelExperiment(directory, id) {
  return withExclusive(directory, () => {
    const state = readState(directory);
    const item = findExperiment(state, id);
    if (!["proposed", "staged", "shadowed", "approved"].includes(item.state)) {
      throw new Error("Experiment is not cancellable");
    }
    item.state = "cancelled";
    item.approvedAt = null;
    journal(state, "cancel", id, null);
    save(directory, state);
    return { id, state: item.state, activeUnchanged: true };
  });
}

export function approveExperiment(directory, id, acknowledgement) {
  if (acknowledgement !== "I_APPROVE_PROMOTION") {
    throw new Error("Explicit local operator acknowledgement required: I_APPROVE_PROMOTION");
  }
  return withExclusive(directory, () => {
    assertRunning(directory, "approveExperiment");
    const state = readState(directory);
    const item = findExperiment(state, id);
    if (item.state !== "shadowed") throw new Error("Run a shadow forecast before approving");
    eligible(state, item);
    requireFreshShadow(directory, item);
    item.state = "approved";
    item.approvedAt = Date.now();
    journal(state, "approve", id, { acknowledgement: true });
    save(directory, state);
    return { id, state: item.state, activeUnchanged: true };
  });
}

export function promoteExperiment(directory, id, acknowledgement) {
  if (acknowledgement !== "PROMOTE_NOW") {
    throw new Error("Promotion requires PROMOTE_NOW acknowledgement");
  }
  return withExclusive(directory, () => {
    assertRunning(directory, "promoteExperiment");
    const state = readState(directory);
    const item = findExperiment(state, id);
    if (item.state !== "approved") throw new Error("Only approved experiments can be promoted");
    if (state.history.length >= MAX_HISTORY) {
      throw new Error("Rollback history is full: archive required");
    }
    const best = eligible(state, item);
    requireFreshShadow(directory, item);
    const previous = state.active;
    state.history.push({ ...previous });
    state.active = {
      revision: previous.revision + 1,
      genome: validateGenome(best.genome),
      fingerprint: best.fingerprint,
      promotedFrom: id,
      updatedAt: Date.now(),
    };
    item.state = "promoted";
    item.promotedAt = Date.now();
    journal(state, "promote", id, {
      previousRevision: previous.revision,
      previousFingerprint: previous.fingerprint,
      promotedFingerprint: best.fingerprint,
    });
    save(directory, state);
    return { active: state.active, previousRevision: previous.revision,
      rollbackAvailable: state.history.length > 0 };
  });
}

export function rollbackConfig(directory, acknowledgement) {
  if (acknowledgement !== "ROLLBACK_NOW") {
    throw new Error("Rollback requires ROLLBACK_NOW acknowledgement");
  }
  return withExclusive(directory, () => {
    const state = readState(directory);
    const previous = state.history.pop();
    if (!previous) throw new Error("No previous configuration is available for rollback");
    const from = state.active;
    state.active = {
      revision: from.revision + 1,
      genome: validateGenome(previous.genome),
      fingerprint: previous.fingerprint,
      promotedFrom: null,
      updatedAt: Date.now(),
    };
    // An approval cannot remain armed across a configuration revision change.
    for (const item of state.experiments) {
      if (["staged", "shadowed", "approved"].includes(item.state)) {
        item.state = "superseded";
      }
    }
    journal(state, "rollback", null, {
      previousActiveRevision: from.revision,
      restoredFingerprint: state.active.fingerprint,
    });
    save(directory, state);
    return { active: state.active, rollbackDepth: state.history.length };
  });
}

export function auditTrail(directory = dataDirectory(), limit = 50) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_AUDIT) {
    throw new Error("Invalid audit limit");
  }
  return readState(directory).audit.slice(-limit);
}
