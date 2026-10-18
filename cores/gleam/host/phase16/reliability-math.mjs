// Offline reliability accounting, incident windows, SLOs and error budgets.
import {
  assert, boundedArray, finite, integer, object, safeClone,
} from "./primitives.mjs";
import { median, quantile, summarize, mean } from "./statistics.mjs";
import {
  normalizeInterval, unionIntervals, duration, intersectInterval,
} from "./temporal.mjs";

export function normalizeObservation(raw) {
  object(raw);
  const at = integer(raw.at, 0, Number.MAX_SAFE_INTEGER);
  const ok = raw.ok === true;
  assert(typeof raw.ok === "boolean", "E_OBSERVATION",
    "Observation requires explicit boolean success");
  const durationMs = integer(raw.durationMs ?? 0, 0, 3_600_000);
  const category = typeof raw.category === "string" ?
    raw.category.slice(0, 128) : "default";
  return { at, ok, durationMs, category,
    value: raw.value === undefined ? null : finite(raw.value) };
}
export function normalizeObservations(raw) {
  return boundedArray(raw, 8192).map(normalizeObservation)
    .sort((a, b) => a.at - b.at);
}
export function serviceLevel(raw, target = 0.999) {
  const items = normalizeObservations(raw);
  const goal = finite(target);
  assert(goal > 0 && goal <= 1, "E_SLO_TARGET",
    "SLO target must be in (0,1]");
  const successes = items.filter(row => row.ok).length;
  const failed = items.length - successes;
  const availability = items.length ? successes / items.length : null;
  const permittedErrors = items.length * (1 - goal);
  return {
    target: goal, total: items.length, successes, failures: failed,
    availability,
    errorsAllowed: permittedErrors,
    errorBudgetRemaining: permittedErrors - failed,
    met: availability === null ? null : availability >= goal,
  };
}
export function percentileLatency(raw, percentiles = [0.5, 0.9, 0.95, 0.99]) {
  const items = normalizeObservations(raw);
  const durations = items.map(item => item.durationMs);
  const probabilities = boundedArray(percentiles, 32).map(finite);
  return probabilities.map(p => {
    assert(p >= 0 && p <= 1, "E_PERCENTILE",
      "Percentile must be between zero and one");
    return { percentile: p, milliseconds: quantile(durations, p) };
  });
}
export function burnRate(raw, target, horizon) {
  const items = normalizeObservations(raw);
  const interval = normalizeInterval(horizon);
  const scoped = items.filter(item => item.at >= interval.start &&
    item.at < interval.end);
  const result = serviceLevel(scoped, target);
  const budgetRatio = 1 - target;
  const errorRatio = scoped.length ?
    result.failures / scoped.length : 0;
  return {
    window: interval,
    observations: scoped.length,
    errors: result.failures,
    burn: budgetRatio ? errorRatio / budgetRatio : null,
    consumed: errorRatio,
    target,
  };
}
export function multiWindowBurn(raw, target, windows) {
  const observations = normalizeObservations(raw);
  const horizons = boundedArray(windows, 32);
  return horizons.map(window => burnRate(observations, target, window));
}
export function outageIntervals(raw, thresholdMs = 90_000) {
  const items = normalizeObservations(raw);
  const threshold = integer(thresholdMs, 1000, 86_400_000);
  const failures = [];
  let started = null;
  let lastSeen = null;
  for (const item of items) {
    if (!item.ok) {
      if (started === null) started = item.at;
      lastSeen = item.at;
    } else if (started !== null) {
      failures.push({ start: started, end: item.at,
        observations: lastSeen === started ? 1 : 2 });
      started = null;
      lastSeen = null;
    }
  }
  if (started !== null) {
    failures.push({ start: started,
      end: lastSeen + threshold, ongoing: true });
  }
  return unionIntervals(failures);
}
export function downtime(raw, horizon) {
  const window = normalizeInterval(horizon);
  const outages = outageIntervals(raw);
  const clipped = outages.map(item => intersectInterval(item, window))
    .filter(Boolean);
  const merged = unionIntervals(clipped);
  const unavailableMs = merged.reduce((sum, interval) =>
    sum + duration(interval), 0);
  return {
    horizon: window,
    unavailableMs,
    availableMs: duration(window) - unavailableMs,
    fractionDown: duration(window) ?
      unavailableMs / duration(window) : 0,
    outages: merged,
  };
}
export function meanTimeBetweenFailures(raw) {
  const items = normalizeObservations(raw);
  const failureStarts = [];
  let previous = true;
  for (const row of items) {
    if (!row.ok && previous) failureStarts.push(row.at);
    previous = row.ok;
  }
  const spans = failureStarts.slice(1).map((value, index) =>
    value - failureStarts[index]);
  return { incidents: failureStarts.length, intervals: spans,
    mtbfMs: mean(spans) };
}
export function meanTimeToRecovery(raw) {
  const items = normalizeObservations(raw);
  const intervals = [];
  let started = null;
  for (const row of items) {
    if (!row.ok && started === null) started = row.at;
    if (row.ok && started !== null) {
      intervals.push(row.at - started);
      started = null;
    }
  }
  return { recoveries: intervals.length,
    unrecovered: started !== null,
    intervals, mttrMs: mean(intervals) };
}
export function errorBudgetProjection(raw, target, expectedEvents) {
  const result = serviceLevel(raw, target);
  const next = integer(expectedEvents, 0, 1_000_000);
  const allowance = (result.total + next) * (1 - target);
  return {
    current: result,
    extraObservations: next,
    extraFailuresAllowed: Math.max(0,
      Math.floor(allowance - result.failures)),
    budgetDebt: Math.max(0, result.failures - allowance),
    hypothetical: true,
  };
}
export function anomalyThresholds(raw, latencyCeiling, errorCeiling) {
  const items = normalizeObservations(raw);
  const latency = finite(latencyCeiling);
  const errors = finite(errorCeiling);
  assert(latency >= 0 && errors >= 0 && errors <= 1, "E_THRESHOLD",
    "Invalid alert thresholds");
  const summary = serviceLevel(items, 1 - errors || 1);
  const latencyP95 = quantile(items.map(row => row.durationMs), 0.95);
  const errorRatio = items.length ?
    summary.failures / items.length : 0;
  return {
    latencyP95, errorRatio,
    latencyAlert: latencyP95 !== null && latencyP95 > latency,
    errorAlert: errorRatio > errors,
    evaluated: items.length,
  };
}
export function confidenceUptime(raw) {
  const items = normalizeObservations(raw);
  const success = items.filter(row => row.ok).length;
  const n = items.length;
  if (!n) return { lower: null, upper: null, samples: 0 };
  // Wilson 95% interval without normal approximation at the boundary.
  const z = 1.959963984540054;
  const p = success / n;
  const divisor = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / divisor;
  const margin = z * Math.sqrt(p * (1 - p) / n +
    z * z / (4 * n * n)) / divisor;
  return { lower: Math.max(0, center - margin),
    upper: Math.min(1, center + margin), samples: n };
}
export function incidentSummary(raw) {
  const items = normalizeObservations(raw);
  const byCategory = new Map();
  for (const item of items) {
    if (!byCategory.has(item.category)) byCategory.set(item.category, []);
    byCategory.get(item.category).push(item);
  }
  return [...byCategory].sort(([a], [b]) =>
    a.localeCompare(b)).map(([category, values]) => ({
    category, count: values.length,
    availability: serviceLevel(values, 0.99).availability,
    latency: summarize(values.map(row => row.durationMs)),
    recovery: meanTimeToRecovery(values),
  }));
}
export function trendAvailability(raw, windowSize = 100) {
  const items = normalizeObservations(raw);
  const size = integer(windowSize, 1, 2048);
  const points = [];
  let successful = 0;
  for (let i = 0; i < items.length; i++) {
    successful += Number(items[i].ok);
    if (i >= size) successful -= Number(items[i - size].ok);
    if (i >= size - 1) points.push({
      at: items[i].at,
      availability: successful / size,
    });
  }
  return points;
}
export function reliabilityComparison(before, after, target = 0.99) {
  const a = serviceLevel(before, target);
  const b = serviceLevel(after, target);
  return {
    before: a, after: b,
    availabilityDelta: a.availability === null ||
      b.availability === null ? null :
      b.availability - a.availability,
    latencyDelta: median(normalizeObservations(after).map(row =>
      row.durationMs)) - median(normalizeObservations(before).map(row =>
      row.durationMs)),
    causalClaim: false,
  };
}
