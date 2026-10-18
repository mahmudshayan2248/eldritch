// Pure diagnostic timeseries, alarms, histograms, and signal correlation.
import {
  assert, boundedArray, digest, finite, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";
import { summarize, quantile, mean, deviation } from "./statistics.mjs";

export function normalizeMetric(raw) {
  object(raw, "metric");
  const name = identifier(raw.name);
  const at = integer(raw.at, 0, Number.MAX_SAFE_INTEGER);
  const value = finite(raw.value);
  const dimensions = raw.dimensions ?? {};
  object(dimensions, "metric dimensions");
  const labels = {};
  for (const [key, entry] of Object.entries(dimensions)) {
    identifier(key);
    labels[key] = text(entry, 256);
  }
  return { name, at, value, dimensions: labels };
}
export function normalizeMetrics(raw) {
  return boundedArray(raw, 8192).map(normalizeMetric)
    .sort((a, b) => a.at - b.at ||
      a.name.localeCompare(b.name));
}
export function groupMetrics(raw, by = ["name"]) {
  const samples = normalizeMetrics(raw);
  const grouping = boundedArray(by, 16).map(identifier);
  const groups = new Map();
  for (const metric of samples) {
    const keys = grouping.map(name => name === "name" ?
      metric.name : metric.dimensions[name] ?? null);
    const hash = JSON.stringify(keys);
    if (!groups.has(hash)) {
      groups.set(hash, { keys, metrics: [] });
    }
    groups.get(hash).metrics.push(metric);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, group]) => ({
      group: JSON.parse(key), samples: group.metrics,
    }));
}
export function metricSummary(raw, options = {}) {
  const rows = normalizeMetrics(raw);
  object(options);
  const since = integer(options.since ?? 0, 0,
    Number.MAX_SAFE_INTEGER);
  const until = integer(options.until ?? Number.MAX_SAFE_INTEGER,
    since, Number.MAX_SAFE_INTEGER);
  const scoped = rows.filter(row =>
    row.at >= since && row.at <= until);
  return groupMetrics(scoped).map(group => ({
    group: group.group,
    firstAt: group.samples[0]?.at ?? null,
    lastAt: group.samples.at(-1)?.at ?? null,
    ...summarize(group.samples.map(row => row.value)),
  }));
}
export function aggregateByWindow(raw, widthMs = 60_000) {
  const rows = normalizeMetrics(raw);
  const width = integer(widthMs, 1_000, 86_400_000);
  const buckets = new Map();
  for (const metric of rows) {
    const at = Math.floor(metric.at / width) * width;
    const id = metric.name + ":" + at;
    if (!buckets.has(id)) {
      buckets.set(id, { name: metric.name, at, values: [] });
    }
    buckets.get(id).values.push(metric.value);
  }
  return [...buckets.values()].sort((a, b) =>
    a.at - b.at || a.name.localeCompare(b.name))
    .map(item => ({
      name: item.name, start: item.at, end: item.at + width,
      count: item.values.length,
      mean: mean(item.values),
      min: Math.min(...item.values),
      max: Math.max(...item.values),
      p95: quantile(item.values, 0.95),
    }));
}
export function normalizeAlarm(raw) {
  object(raw, "alarm policy");
  const id = identifier(raw.id);
  const metric = identifier(raw.metric);
  const operator = raw.operator;
  assert(["gt", "gte", "lt", "lte", "outside", "inside"].includes(operator),
    "E_ALARM_OP", "Unsupported alert comparator");
  const threshold = finite(raw.threshold);
  const second = raw.second === undefined ? null : finite(raw.second);
  if (["outside", "inside"].includes(operator)) {
    assert(second !== null && threshold <= second,
      "E_ALARM_BOUNDS", "Invalid double threshold");
  }
  const minimumSamples = integer(raw.minimumSamples ?? 1, 1, 1024);
  const horizonMs = integer(raw.horizonMs ?? 300_000, 1000,
    86_400_000);
  return { id, metric, operator, threshold, second,
    minimumSamples, horizonMs };
}
export function alarmCondition(policy, value) {
  const rule = normalizeAlarm(policy);
  const measured = finite(value);
  if (rule.operator === "gt") return measured > rule.threshold;
  if (rule.operator === "gte") return measured >= rule.threshold;
  if (rule.operator === "lt") return measured < rule.threshold;
  if (rule.operator === "lte") return measured <= rule.threshold;
  if (rule.operator === "outside") {
    return measured < rule.threshold || measured > rule.second;
  }
  return measured >= rule.threshold && measured <= rule.second;
}
export function evaluateAlarms(rawMetrics, rawRules, now) {
  const rows = normalizeMetrics(rawMetrics);
  const rules = boundedArray(rawRules, 128).map(normalizeAlarm);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  return rules.map(rule => {
    const scoped = rows.filter(row => row.name === rule.metric &&
      row.at > at - rule.horizonMs && row.at <= at);
    const triggered = scoped.filter(row =>
      alarmCondition(rule, row.value));
    const firing = scoped.length >= rule.minimumSamples &&
      triggered.length >= rule.minimumSamples;
    return {
      id: rule.id, metric: rule.metric, firing,
      observed: scoped.length,
      triggered: triggered.length,
      lastValue: scoped.at(-1)?.value ?? null,
      severity: firing ? "warning" : "ok",
      readOnly: true,
    };
  });
}
export function detectStepChange(raw, threshold = 3) {
  const rows = normalizeMetrics(raw);
  const z = finite(threshold);
  assert(z > 0 && z <= 100, "E_STEP_THRESHOLD",
    "Invalid change threshold");
  const findings = [];
  for (const group of groupMetrics(rows)) {
    const samples = group.samples.map(row => row.value);
    if (samples.length < 8) continue;
    const midpoint = Math.floor(samples.length / 2);
    const baseline = samples.slice(0, midpoint);
    const recent = samples.slice(midpoint);
    const spread = deviation(baseline);
    const changed = Math.abs(mean(recent) - mean(baseline));
    if (!spread && changed) {
      findings.push({ group: group.group, code: "step-change",
        delta: changed, zScore: null });
    } else if (spread && changed > z * spread) {
      findings.push({ group: group.group, code: "step-change",
        delta: changed, zScore: changed / spread });
    }
  }
  return findings;
}
export function detectStaleMetrics(raw, now, maxAgeMs) {
  const rows = normalizeMetrics(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const timeout = integer(maxAgeMs, 1, 86_400_000);
  const mostRecent = new Map();
  for (const row of rows) {
    mostRecent.set(row.name, Math.max(
      mostRecent.get(row.name) ?? 0, row.at));
  }
  return [...mostRecent].filter(([, time]) =>
    at - time >= timeout).map(([name, lastAt]) => ({
    name, lastAt, ageMs: at - lastAt,
  })).sort((a, b) => b.ageMs - a.ageMs ||
    a.name.localeCompare(b.name));
}
export function correlateMetrics(raw, first, second) {
  const rows = normalizeMetrics(raw);
  const a = identifier(first);
  const b = identifier(second);
  const byName = new Map();
  for (const row of rows) {
    if (!byName.has(row.name)) byName.set(row.name, new Map());
    byName.get(row.name).set(row.at, row.value);
  }
  const xs = byName.get(a) ?? new Map();
  const ys = byName.get(b) ?? new Map();
  const overlapping = [...xs.keys()].filter(at => ys.has(at)).sort();
  if (overlapping.length < 2) {
    return { pairs: overlapping.length, correlation: null };
  }
  const left = overlapping.map(at => xs.get(at));
  const right = overlapping.map(at => ys.get(at));
  const mx = mean(left), my = mean(right);
  const numerator = left.reduce((sum, item, index) =>
    sum + (item - mx) * (right[index] - my), 0);
  const denominator = Math.sqrt(left.reduce((sum, item) =>
    sum + (item - mx) ** 2, 0) * right.reduce((sum, item) =>
    sum + (item - my) ** 2, 0));
  return { pairs: overlapping.length,
    correlation: denominator ? numerator / denominator : null };
}
export function metricDiagnostics(raw) {
  const rows = normalizeMetrics(raw);
  const names = [...new Set(rows.map(row => row.name))].sort();
  const dup = new Set();
  const repeated = [];
  for (const row of rows) {
    const key = JSON.stringify([row.name, row.at, row.dimensions]);
    if (dup.has(key)) repeated.push({ name: row.name, at: row.at });
    dup.add(key);
  }
  return {
    samples: rows.length,
    series: names,
    duplicates: repeated,
    earliest: rows[0]?.at ?? null,
    latest: rows.at(-1)?.at ?? null,
    fingerprint: digest(rows),
  };
}
export function compareMetricWindows(raw, name, a, b) {
  const rows = normalizeMetrics(raw).filter(row =>
    row.name === identifier(name));
  const first = rows.filter(row => row.at >= a.start &&
    row.at < a.end).map(row => row.value);
  const second = rows.filter(row => row.at >= b.start &&
    row.at < b.end).map(row => row.value);
  return {
    before: summarize(first), after: summarize(second),
    deltaMean: first.length && second.length ?
      mean(second) - mean(first) : null,
    causal: false, readOnly: true,
  };
}
