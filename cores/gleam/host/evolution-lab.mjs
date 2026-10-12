// Phase 4 deterministic experiment sandbox.
// Pure math on fixed synthetic fixtures. No network, file system, child processes,
// eval, user-supplied code, or production writes are performed in this module.
import { createHash } from "node:crypto";
import * as gleamEvolution from "../build/dev/javascript/eldritch_native/eldritch_native/evolution.mjs";

export const EVALUATOR_VERSION = "phase4-simulation/1";
export const GENOME_LIMITS = Object.freeze({
  observationMs: [300_000, 3_600_000],
  anomalyThreshold: [50, 99],
  attentionBudget: [1, 100],
});

// These cases are deliberately synthetic; benchmark scores are NOT field performance.
// Held-out fixtures must be satisfied as well as the training fixtures.
const DATASET = Object.freeze({
  training: [
    {
      name: "steady-signal", horizonMs: 3_600_000,
      events: [
        [60_000, 95, true], [180_000, 52, false], [480_000, 79, false],
        [840_000, 82, true], [1_250_000, 80, false], [1_710_000, 86, true],
        [2_700_000, 74, false], [3_000_000, 99, true],
      ],
    },
    {
      name: "busy-hour", horizonMs: 3_600_000,
      events: [
        [100_000, 88, true], [230_000, 77, false], [390_000, 83, true],
        [690_000, 80, false], [1_020_000, 92, true],
        [1_980_000, 55, false], [2_100_000, 85, true],
        [3_100_000, 94, true],
      ],
    },
  ],
  holdout: [
    {
      name: "unseen-mix", horizonMs: 3_600_000,
      events: [
        [90_000, 90, true], [310_000, 78, false], [640_000, 97, true],
        [960_000, 80, false], [1_500_000, 84, true], [2_650_000, 72, false],
        [3_270_000, 91, true],
      ],
    },
    {
      name: "scarce-observations", horizonMs: 7_200_000,
      events: [
        [120_000, 93, true], [1_100_000, 80, false],
        [2_460_000, 83, true], [4_270_000, 65, false],
        [5_960_000, 95, true],
      ],
    },
  ],
});

const digest = (data) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
export const DATASET_HASH = digest(DATASET);

export function validateGenome(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !==
      "anomalyThreshold,attentionBudget,observationMs") {
    throw new Error("Invalid genome fields");
  }
  for (const [key, [minimum, maximum]] of Object.entries(GENOME_LIMITS)) {
    if (!Number.isSafeInteger(value[key]) ||
        value[key] < minimum || value[key] > maximum) {
      throw new Error("Genome parameter out of bounds: " + key);
    }
  }
  return Object.freeze({ observationMs: value.observationMs,
    anomalyThreshold: value.anomalyThreshold,
    attentionBudget: value.attentionBudget });
}

function fromGleam(genome) {
  return validateGenome({
    observationMs: genome.observation_ms,
    anomalyThreshold: genome.anomaly_threshold,
    attentionBudget: genome.attention_budget,
  });
}

export function initialGenome() {
  return fromGleam(gleamEvolution.seed());
}

export function mutateGenome(genome, seed) {
  const parent = validateGenome(genome);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 1_000_000_000) {
    throw new Error("Mutation seed must be an integer between 0 and 1000000000");
  }
  const typed = gleamEvolution.from_values(
    parent.observationMs, parent.anomalyThreshold, parent.attentionBudget,
  );
  return fromGleam(gleamEvolution.mutate(typed, seed));
}

export function fingerprintGenome(genome) {
  return digest(validateGenome(genome));
}

function simulationCase(genome, scenario) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let reported = 0;
  let latencyMs = 0;
  const ordered = [...scenario.events].sort((a, b) => a[0] - b[0]);
  for (const [atMs, severity, actionable] of ordered) {
    // Every simulated signal is checked on the next hypothetical poll.
    const detected = severity >= genome.anomalyThreshold &&
      reported < genome.attentionBudget;
    if (detected) {
      reported++;
      if (actionable) {
        truePositives++;
        latencyMs += Math.ceil(atMs / genome.observationMs) *
          genome.observationMs - atMs;
      } else {
        falsePositives++;
      }
    } else if (actionable) {
      falseNegatives++;
    }
  }
  const polls = Math.ceil(scenario.horizonMs / genome.observationMs);
  const score =
    100 * truePositives - 130 * falsePositives - 120 * falseNegatives -
    2 * polls - Math.ceil(latencyMs / 60_000) - reported;
  return { name: scenario.name, score, truePositives,
    falsePositives, falseNegatives, polls, latencyMs, reported };
}

function aggregate(genome, dataset) {
  const cases = dataset.map((item) => simulationCase(genome, item));
  return {
    score: cases.reduce((sum, item) => sum + item.score, 0),
    truePositives: cases.reduce((sum, item) => sum + item.truePositives, 0),
    falsePositives: cases.reduce((sum, item) => sum + item.falsePositives, 0),
    falseNegatives: cases.reduce((sum, item) => sum + item.falseNegatives, 0),
    polls: cases.reduce((sum, item) => sum + item.polls, 0),
    cases,
  };
}

export function evaluateGenome(genome) {
  const checked = validateGenome(genome);
  return {
    evaluator: EVALUATOR_VERSION,
    datasetHash: DATASET_HASH,
    training: aggregate(checked, DATASET.training),
    holdout: aggregate(checked, DATASET.holdout),
  };
}

export function acceptance(baseline, candidate) {
  if (baseline.datasetHash !== DATASET_HASH ||
      candidate.datasetHash !== DATASET_HASH ||
      baseline.evaluator !== EVALUATOR_VERSION ||
      candidate.evaluator !== EVALUATOR_VERSION) {
    throw new Error("Evaluation version or dataset mismatch");
  }
  const margin = Math.max(1, Math.ceil(Math.abs(baseline.training.score) / 100));
  const accepted =
    candidate.training.score >= baseline.training.score + margin &&
    candidate.holdout.score >= baseline.holdout.score &&
    candidate.training.falsePositives <= baseline.training.falsePositives &&
    candidate.training.falseNegatives <= baseline.training.falseNegatives &&
    candidate.holdout.falsePositives <= baseline.holdout.falsePositives &&
    candidate.holdout.falseNegatives <= baseline.holdout.falseNegatives;
  return { accepted, requiredTrainingGain: margin,
    trainingGain: candidate.training.score - baseline.training.score,
    holdoutGain: candidate.holdout.score - baseline.holdout.score,
    reason: accepted ? "passes-bounded-simulation" : "insufficient-or-regressed-simulation" };
}

export function explore(genome, seed, count = 8) {
  const parent = validateGenome(genome);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 999_999_000 ||
      !Number.isSafeInteger(count) || count < 1 || count > 16) {
    throw new Error("Experiment seed/count outside bounded limits");
  }
  const baseline = evaluateGenome(parent);
  const fingerprints = new Set([fingerprintGenome(parent)]);
  const candidates = [];
  for (let index = 0; index < count; index++) {
    const nextSeed = seed + index;
    const proposal = mutateGenome(parent, nextSeed);
    const fingerprint = fingerprintGenome(proposal);
    if (fingerprints.has(fingerprint)) continue;
    fingerprints.add(fingerprint);
    const evaluation = evaluateGenome(proposal);
    candidates.push({
      seed: nextSeed, genome: proposal, fingerprint, evaluation,
      gate: acceptance(baseline, evaluation),
    });
  }
  // Deterministic tie-breaking independent of filesystem or clock.
  candidates.sort((a, b) =>
    Number(b.gate.accepted) - Number(a.gate.accepted) ||
    b.evaluation.holdout.score - a.evaluation.holdout.score ||
    b.evaluation.training.score - a.evaluation.training.score ||
    a.seed - b.seed);
  const best = candidates.find((candidate) => candidate.gate.accepted) ?? null;
  return { baseline, candidates, best };
}
