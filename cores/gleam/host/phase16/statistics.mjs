// Reproducible finite-number statistics for deterministic task profiles.
import {
  assert, boundedArray, finite, integer, object, safeClone,
} from "./primitives.mjs";

export function numbers(raw, maximum = 8192) {
  const values = boundedArray(raw, maximum, "numeric samples");
  return values.map((value, index) => finite(value, "sample " + index));
}
export function total(raw) {
  return numbers(raw).reduce((sum, value) => sum + value, 0);
}
export function mean(raw) {
  const samples = numbers(raw);
  return samples.length ? total(samples) / samples.length : null;
}
export function median(raw) {
  const samples = numbers(raw).sort((a, b) => a - b);
  if (!samples.length) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid] :
    (samples[mid - 1] + samples[mid]) / 2;
}
export function quantile(raw, probability) {
  const data = numbers(raw).sort((a, b) => a - b);
  const p = finite(probability);
  assert(p >= 0 && p <= 1, "E_QUANTILE",
    "Quantile probability must be in [0,1]");
  if (!data.length) return null;
  const index = (data.length - 1) * p;
  const floor = Math.floor(index);
  const fraction = index - floor;
  return floor + 1 < data.length ?
    data[floor] * (1 - fraction) + data[floor + 1] * fraction :
    data[floor];
}
export function variance(raw, sample = false) {
  const data = numbers(raw);
  if (data.length <= Number(sample)) return null;
  const center = mean(data);
  const sum = data.reduce((value, item) =>
    value + (item - center) ** 2, 0);
  return sum / (data.length - Number(sample));
}
export function deviation(raw, sample = false) {
  const value = variance(raw, sample);
  return value === null ? null : Math.sqrt(value);
}
export function mode(raw) {
  const data = numbers(raw);
  if (!data.length) return [];
  const counts = new Map();
  for (const value of data) counts.set(value, (counts.get(value) ?? 0) + 1);
  const greatest = Math.max(...counts.values());
  return [...counts].filter(row => row[1] === greatest).map(row => row[0])
    .sort((a, b) => a - b);
}
export function summarize(raw) {
  const data = numbers(raw);
  const sorted = [...data].sort((a, b) => a - b);
  return {
    count: data.length,
    min: sorted[0] ?? null,
    max: sorted.at(-1) ?? null,
    sum: total(data),
    mean: mean(data),
    median: median(data),
    mode: mode(data),
    variancePopulation: variance(data),
    varianceSample: variance(data, true),
    standardDeviation: deviation(data),
    q1: quantile(data, 0.25),
    q3: quantile(data, 0.75),
    interquartileRange: data.length ?
      quantile(data, 0.75) - quantile(data, 0.25) : null,
  };
}
export function covariance(first, second, sample = false) {
  const x = numbers(first);
  const y = numbers(second);
  assert(x.length === y.length, "E_VECTOR",
    "Paired sample lengths differ");
  if (x.length <= Number(sample)) return null;
  const mx = mean(x);
  const my = mean(y);
  return x.reduce((sum, value, index) =>
    sum + (value - mx) * (y[index] - my), 0) /
      (x.length - Number(sample));
}
export function pearson(first, second) {
  const x = numbers(first);
  const y = numbers(second);
  const sdX = deviation(x);
  const sdY = deviation(y);
  if (!x.length || sdX === 0 || sdY === 0) return null;
  return covariance(x, y) / (sdX * sdY);
}
export function linearRegression(first, second) {
  const x = numbers(first);
  const y = numbers(second);
  assert(x.length === y.length, "E_VECTOR", "Paired sample lengths differ");
  const vx = variance(x);
  if (vx === null || vx === 0) return null;
  const slope = covariance(x, y) / vx;
  const intercept = mean(y) - slope * mean(x);
  const fitted = x.map(value => intercept + slope * value);
  const residuals = y.map((value, index) => value - fitted[index]);
  const squareError = total(residuals.map(value => value * value));
  const totalError = total(y.map(value => (value - mean(y)) ** 2));
  return {
    slope, intercept, fitted, residuals, squareError,
    rSquared: totalError ? 1 - squareError / totalError : null,
  };
}
export function movingAverage(raw, window) {
  const data = numbers(raw);
  const n = integer(window, 1, data.length || 1, "window");
  const result = [];
  let running = 0;
  for (let i = 0; i < data.length; i++) {
    running += data[i];
    if (i >= n) running -= data[i - n];
    if (i >= n - 1) result.push(running / n);
  }
  return result;
}
export function exponentialAverage(raw, alpha) {
  const data = numbers(raw);
  const smoothing = finite(alpha);
  assert(smoothing > 0 && smoothing <= 1, "E_ALPHA",
    "Smoothing rate must be in (0,1]");
  const result = [];
  for (const item of data) {
    result.push(result.length ?
      smoothing * item + (1 - smoothing) * result.at(-1) : item);
  }
  return result;
}
export function difference(raw, lag = 1) {
  const data = numbers(raw);
  const n = integer(lag, 1, data.length || 1, "lag");
  return data.slice(n).map((value, i) => value - data[i]);
}
export function cumulative(raw) {
  const data = numbers(raw);
  const result = [];
  let current = 0;
  for (const item of data) {
    current += item;
    result.push(current);
  }
  return result;
}
export function rankValues(raw) {
  const data = numbers(raw);
  const sorted = data.map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const result = new Array(data.length);
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length &&
      sorted[end].value === sorted[start].value) end++;
    const rank = (start + end + 1) / 2;
    for (let at = start; at < end; at++) {
      result[sorted[at].index] = rank;
    }
    start = end;
  }
  return result;
}
export function spearman(first, second) {
  return pearson(rankValues(first), rankValues(second));
}
export function zScores(raw) {
  const data = numbers(raw);
  const center = mean(data);
  const spread = deviation(data);
  return data.map(value => spread ? (value - center) / spread : 0);
}
export function normalizeRange(raw, minimum = 0, maximum = 1) {
  const data = numbers(raw);
  const lower = finite(minimum);
  const upper = finite(maximum);
  assert(upper >= lower, "E_RANGE", "Invalid normalization interval");
  if (!data.length) return [];
  const smallest = Math.min(...data);
  const largest = Math.max(...data);
  const gap = largest - smallest;
  return data.map(value => gap ?
    lower + (value - smallest) / gap * (upper - lower) :
    (lower + upper) / 2);
}
export function weightedMean(values, weights) {
  const data = numbers(values);
  const w = numbers(weights);
  assert(data.length === w.length, "E_WEIGHT",
    "Weight and data lengths differ");
  assert(w.every(v => v >= 0), "E_WEIGHT", "Negative weight unsupported");
  const sumWeights = total(w);
  if (!sumWeights) return null;
  return data.reduce((sum, value, index) =>
    sum + value * w[index], 0) / sumWeights;
}
export function histogram(raw, edges) {
  const data = numbers(raw);
  const bins = numbers(edges, 256);
  assert(bins.length >= 2 && bins.every((edge, i) =>
    i === 0 || edge > bins[i - 1]), "E_BINS",
  "Bin edges must be strictly ascending");
  const counts = Array(bins.length - 1).fill(0);
  let below = 0, above = 0;
  for (const value of data) {
    if (value < bins[0]) { below++; continue; }
    if (value > bins.at(-1)) { above++; continue; }
    let found = false;
    for (let i = 0; i < counts.length; i++) {
      if (value >= bins[i] &&
        (value < bins[i + 1] || i === counts.length - 1)) {
        counts[i]++;
        found = true;
        break;
      }
    }
    if (!found) above++;
  }
  return { edges: bins, counts, below, above };
}
export function outliersIqr(raw, multiplier = 1.5) {
  const data = numbers(raw);
  const m = finite(multiplier);
  assert(m >= 0 && m <= 100, "E_OUTLIER",
    "Outlier multiplier out of bounds");
  if (data.length < 4) return { indices: [], values: [],
    lower: null, upper: null };
  const first = quantile(data, 0.25);
  const third = quantile(data, 0.75);
  const range = third - first;
  const lower = first - m * range;
  const upper = third + m * range;
  const indices = data.map((value, index) =>
    value < lower || value > upper ? index : -1)
    .filter(index => index >= 0);
  return { indices, values: indices.map(index => data[index]), lower, upper };
}
export function bootstrapMeans(raw, replicates = 100, seed = 1) {
  const data = numbers(raw, 1024);
  const count = integer(replicates, 1, 512, "bootstrap replicates");
  let state = integer(seed, 1, 2147483646, "random seed");
  const next = () => {
    state = state * 16807 % 2147483647;
    return state / 2147483647;
  };
  if (!data.length) return [];
  const values = [];
  for (let iteration = 0; iteration < count; iteration++) {
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      sum += data[Math.floor(next() * data.length)];
    }
    values.push(sum / data.length);
  }
  return values;
}
export function confidenceBootstrap(raw, replicates = 200,
  confidence = 0.95, seed = 1) {
  const p = finite(confidence);
  assert(p > 0 && p < 1, "E_CONFIDENCE",
    "Confidence must be strictly between zero and one");
  const values = bootstrapMeans(raw, replicates, seed);
  if (!values.length) return null;
  return { lower: quantile(values, (1 - p) / 2),
    upper: quantile(values, (1 + p) / 2),
    mean: mean(values), confidence: p };
}
