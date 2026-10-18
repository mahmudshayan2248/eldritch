// Pure local experiments: deterministic comparisons and promotion previews.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone, text,
} from "./primitives.mjs";
import { summarize, mean, deviation, quantile } from "./statistics.mjs";

export function normalizeCandidate(raw) {
  object(raw, "candidate");
  const id = identifier(raw.id);
  const parameters = safeClone(object(raw.parameters ?? {}));
  const objective = raw.objective ?? "maximize";
  assert(["maximize", "minimize"].includes(objective),
    "E_EXPERIMENT_OBJECTIVE", "Unknown objective");
  const budget = integer(raw.budget ?? 100, 1, 1_000_000);
  const approved = raw.approved === true;
  return { id, parameters, objective, budget, approved };
}
export function normalizeTrial(raw) {
  object(raw, "trial");
  const id = identifier(raw.id);
  const candidate = identifier(raw.candidate);
  const seed = integer(raw.seed, 1, 2147483646);
  const score = raw.score;
  assert(typeof score === "number" && Number.isFinite(score),
    "E_EXPERIMENT_SCORE", "Trial must have finite score");
  const cost = integer(raw.cost ?? 0, 0, 1_000_000);
  const durationMs = integer(raw.durationMs ?? 0, 0, 3_600_000);
  return { id, candidate, seed, score, cost, durationMs };
}
export function normalizeExperiment(raw) {
  object(raw);
  const id = identifier(raw.id);
  const candidates = boundedArray(raw.candidates ?? [], 64)
    .map(normalizeCandidate);
  const trials = boundedArray(raw.trials ?? [], 2048)
    .map(normalizeTrial);
  const ids = new Set();
  for (const candidate of candidates) {
    assert(!ids.has(candidate.id), "E_EXPERIMENT_DUP",
      "Duplicate candidate");
    ids.add(candidate.id);
  }
  const trialIds = new Set();
  for (const trial of trials) {
    assert(ids.has(trial.candidate), "E_EXPERIMENT_REF",
      "Trial references unknown candidate");
    assert(!trialIds.has(trial.id), "E_EXPERIMENT_DUP",
      "Duplicate trial");
    trialIds.add(trial.id);
  }
  return { id, candidates, trials };
}
export function candidateStatistics(raw) {
  const lab = normalizeExperiment(raw);
  return lab.candidates.map(candidate => {
    const trials = lab.trials.filter(row =>
      row.candidate === candidate.id);
    const cost = trials.reduce((sum, row) => sum + row.cost, 0);
    return {
      id: candidate.id, objective: candidate.objective,
      approved: candidate.approved,
      trials: trials.length,
      cost,
      budgetRemaining: candidate.budget - cost,
      overBudget: cost > candidate.budget,
      metrics: summarize(trials.map(row => row.score)),
      durationMs: trials.reduce((sum, row) =>
        sum + row.durationMs, 0),
    };
  });
}
export function pairedDifferences(raw, first, second) {
  const lab = normalizeExperiment(raw);
  const a = identifier(first);
  const b = identifier(second);
  const left = lab.trials.filter(t => t.candidate === a);
  const right = lab.trials.filter(t => t.candidate === b);
  const seeds = new Map(right.map(item => [item.seed, item]));
  const pairs = left.filter(item => seeds.has(item.seed))
    .map(item => ({ seed: item.seed, before: item.score,
      after: seeds.get(item.seed).score,
      delta: seeds.get(item.seed).score - item.score }));
  return {
    first: a, second: b, pairs,
    summary: summarize(pairs.map(item => item.delta)),
    comparableSeeds: pairs.length,
  };
}
export function rankCandidates(raw, options = {}) {
  const candidates = candidateStatistics(raw);
  object(options);
  const minimumTrials = integer(options.minimumTrials ?? 3,
    1, 1024);
  const requireApproval = options.requireApproval !== false;
  const eligible = candidates.filter(row =>
    row.trials >= minimumTrials &&
    !row.overBudget && (!requireApproval || row.approved));
  return eligible.sort((a, b) => {
    const left = a.objective === "maximize" ?
      a.metrics.mean : -a.metrics.mean;
    const right = b.objective === "maximize" ?
      b.metrics.mean : -b.metrics.mean;
    return right - left || a.id.localeCompare(b.id);
  });
}
export function promotionPreview(raw, baseline, candidate) {
  const lab = normalizeExperiment(raw);
  const old = identifier(baseline);
  const next = identifier(candidate);
  const comparison = pairedDifferences(lab, old, next);
  const baselineCandidate = lab.candidates.find(item => item.id === old);
  const proposedCandidate = lab.candidates.find(item => item.id === next);
  assert(baselineCandidate && proposedCandidate,
    "E_EXPERIMENT_REF", "Unknown comparison candidate");
  const direction = baselineCandidate.objective === "maximize" ? 1 : -1;
  const changes = comparison.pairs.map(item =>
    item.delta * direction);
  const improvement = mean(changes);
  const safe = proposedCandidate.approved &&
    comparison.pairs.length >= 3;
  return {
    baseline: old, candidate: next,
    comparableTrials: comparison.pairs.length,
    improvement,
    statisticallyProven: false,
    trialConfidenceRequired: true,
    approvedForReview: safe,
    automaticallyPromoted: false,
    externalDeployment: false,
  };
}
export function sensitivityPreview(raw, parameter, values) {
  const lab = normalizeExperiment(raw);
  const key = identifier(parameter);
  const candidates = boundedArray(values, 128);
  const observed = lab.candidates.filter(item =>
    Object.hasOwn(item.parameters, key));
  const grouped = [];
  for (const value of candidates) {
    const matching = observed.filter(candidate =>
      JSON.stringify(candidate.parameters[key]) === JSON.stringify(value));
    const rows = lab.trials.filter(trial =>
      matching.some(candidate => candidate.id === trial.candidate));
    grouped.push({
      value: safeClone(value),
      candidates: matching.map(candidate => candidate.id),
      summary: summarize(rows.map(item => item.score)),
    });
  }
  return { parameter: key, values: grouped,
    previewOnly: true };
}
export function experimentBalance(raw) {
  const lab = normalizeExperiment(raw);
  const byCandidate = new Map();
  for (const trial of lab.trials) {
    byCandidate.set(trial.candidate,
      (byCandidate.get(trial.candidate) ?? 0) + 1);
  }
  const counts = [...byCandidate.values()];
  return {
    counts: Object.fromEntries([...byCandidate].sort(([a], [b]) =>
      a.localeCompare(b))),
    min: counts.length ? Math.min(...counts) : 0,
    max: counts.length ? Math.max(...counts) : 0,
    balanced: counts.length ? Math.max(...counts) ===
      Math.min(...counts) : true,
  };
}
export function experimentDiagnostics(raw) {
  const lab = normalizeExperiment(raw);
  const stats = candidateStatistics(lab);
  const overBudget = stats.filter(row => row.overBudget)
    .map(row => row.id);
  const unapproved = stats.filter(row => !row.approved)
    .map(row => row.id);
  const missingTrials = stats.filter(row => !row.trials)
    .map(row => row.id);
  const seeds = new Map();
  for (const trial of lab.trials) {
    if (!seeds.has(trial.seed)) seeds.set(trial.seed, []);
    seeds.get(trial.seed).push(trial.candidate);
  }
  return {
    id: lab.id, candidates: lab.candidates.length,
    trials: lab.trials.length, overBudget,
    unapproved, missingTrials,
    sharedSeeds: [...seeds.values()].filter(items =>
      new Set(items).size > 1).length,
    fingerprint: digest(lab),
    readyForAutonomousPromotion: false,
  };
}
export function holdoutPreview(raw, fraction = 0.2) {
  const lab = normalizeExperiment(raw);
  assert(typeof fraction === "number" && fraction > 0 &&
    fraction < 1, "E_EXPERIMENT_HOLDOUT", "Invalid holdout ratio");
  const sorted = [...lab.trials].sort((a, b) =>
    a.seed - b.seed || a.id.localeCompare(b.id));
  const cutoff = Math.max(1, Math.floor(sorted.length * fraction));
  return {
    training: sorted.slice(cutoff).map(row => row.id),
    validation: sorted.slice(0, cutoff).map(row => row.id),
    splitBySeed: true, performedEvaluation: false,
  };
}
export function auditExperiment(raw) {
  const lab = normalizeExperiment(raw);
  return {
    id: lab.id, at: null,
    candidateHashes: lab.candidates.map(item => ({
      id: item.id, hash: digest(item),
    })),
    trialHash: digest(lab.trials),
    metrics: candidateStatistics(lab),
    immutableInput: true,
  };
}
