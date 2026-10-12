// Durable, bounded, privacy-preserving operational counters.
// Only aggregate outcomes are stored; no prompts, URLs, worker tokens or errors.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";

const FILE = "operational-metrics.json";
const MAX = 100_000_000;

function blank() {
  return {
    schema: 1, cycles: 0, successes: 0, failures: 0,
    observedSources: 0, plannedTasks: 0, executedTasks: 0,
    lastSuccessAt: null, lastFailureAt: null,
    lastDurationMs: null,
  };
}

function load(dir) {
  const file = join(dir, FILE);
  if (!existsSync(file)) return blank();
  const value = readJsonFile(file, "Operational metrics");
  if (value?.schema !== 1) throw Error("Operational metrics version mismatch");
  for (const key of ["cycles", "successes", "failures",
    "observedSources", "plannedTasks", "executedTasks"]) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > MAX) {
      throw Error("Operational metrics counter corrupt: " + key);
    }
  }
  if (value.cycles !== value.successes + value.failures) {
    throw Error("Operational metrics counters diverged");
  }
  return value;
}

export function metricsStatus(directory = dataDirectory()) {
  return load(directory);
}

export function recordCycle(directory, {
  ok, sources = 0, planned = 0, executed = 0, durationMs = 0,
  at = Date.now(),
}) {
  if (typeof ok !== "boolean" ||
      ![sources, planned, executed, durationMs, at].every(Number.isSafeInteger) ||
      sources < 0 || planned < 0 || executed < 0 ||
      sources > 3 || planned > 256 || executed > 256 ||
      durationMs < 0 || durationMs > 600_000 || at < 0) {
    throw Error("Invalid bounded operational measurements");
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return withExclusive(directory, () => {
    const value = load(directory);
    if (value.cycles >= MAX ||
        value.observedSources + sources > MAX ||
        value.plannedTasks + planned > MAX ||
        value.executedTasks + executed > MAX) {
      throw Error("Operational metric capacity exceeded");
    }
    value.cycles++;
    value[ok ? "successes" : "failures"]++;
    if (ok) {
      value.observedSources += sources;
      value.plannedTasks += planned;
      value.executedTasks += executed;
      value.lastSuccessAt = at;
    } else {
      value.lastFailureAt = at;
    }
    value.lastDurationMs = durationMs;
    writeAtomicJSON(join(directory, FILE), value);
    return { cycles: value.cycles, failures: value.failures };
  });
}
