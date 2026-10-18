// Deterministic bounded vectors and sparse lexical representations.
import {
  assert, boundedArray, finite, identifier, integer, object,
  safeClone,
} from "./primitives.mjs";
import { tokenizeText } from "./text-analysis.mjs";

export function dense(raw) {
  return boundedArray(raw, 2048, "vector").map((value, index) =>
    finite(value, "vector component " + index));
}
export function sameSize(a, b) {
  assert(a.length === b.length, "E_VECTOR_SIZE",
    "Vector dimensions differ");
}
export function dot(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return a.reduce((sum, value, index) => sum + value * b[index], 0);
}
export function norm(raw, order = 2) {
  const vector = dense(raw);
  if (order === Infinity) return vector.length ?
    Math.max(...vector.map(Math.abs)) : 0;
  const p = finite(order);
  assert(p >= 1 && p <= 100, "E_VECTOR_NORM",
    "Norm exponent out of bounds");
  return vector.reduce((sum, value) =>
    sum + Math.abs(value) ** p, 0) ** (1 / p);
}
export function normalize(raw) {
  const vector = dense(raw);
  const magnitude = norm(vector);
  return magnitude ? vector.map(value => value / magnitude) :
    vector.map(() => 0);
}
export function cosine(first, second) {
  const a = dense(first), b = dense(second);
  const denominator = norm(a) * norm(b);
  return denominator ? dot(a, b) / denominator : 0;
}
export function euclidean(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return Math.sqrt(a.reduce((sum, value, index) =>
    sum + (value - b[index]) ** 2, 0));
}
export function manhattan(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return a.reduce((sum, value, index) =>
    sum + Math.abs(value - b[index]), 0);
}
export function chebyshev(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return a.length ? Math.max(...a.map((value, index) =>
    Math.abs(value - b[index]))) : 0;
}
export function add(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return a.map((value, index) => value + b[index]);
}
export function subtract(first, second) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  return a.map((value, index) => value - b[index]);
}
export function scale(vector, scalar) {
  const factor = finite(scalar);
  return dense(vector).map(value => value * factor);
}
export function lerp(first, second, alpha) {
  const a = dense(first), b = dense(second);
  sameSize(a, b);
  const proportion = finite(alpha);
  assert(proportion >= 0 && proportion <= 1, "E_VECTOR_LERP",
    "Blend coefficient out of bounds");
  return a.map((value, index) =>
    value * (1 - proportion) + b[index] * proportion);
}
export function centroid(vectors) {
  const rows = boundedArray(vectors, 512).map(dense);
  if (!rows.length) return [];
  const count = rows[0].length;
  assert(rows.every(row => row.length === count), "E_VECTOR_SIZE",
    "Vectors have inconsistent dimensions");
  return Array.from({ length: count }, (_, index) =>
    rows.reduce((sum, row) => sum + row[index], 0) / rows.length);
}
export function pairwiseDistances(vectors, metric = "euclidean") {
  const rows = boundedArray(vectors, 128).map(dense);
  assert(["euclidean", "manhattan", "cosine"].includes(metric),
    "E_VECTOR_METRIC", "Unsupported metric");
  const distance = metric === "euclidean" ? euclidean :
    metric === "manhattan" ? manhattan :
    (a, b) => 1 - cosine(a, b);
  return rows.map((row, i) => rows.map((other, j) =>
    i === j ? 0 : distance(row, other)));
}
export function nearestVectors(query, candidates, options = {}) {
  const needle = dense(query);
  const rows = boundedArray(candidates, 512).map(dense);
  object(options);
  const method = options.method ?? "cosine";
  assert(["cosine", "euclidean", "manhattan"].includes(method),
    "E_VECTOR_METRIC", "Unknown distance metric");
  const limit = integer(options.limit ?? 10, 1, 512);
  return rows.map((row, index) => {
    sameSize(needle, row);
    const distance = method === "euclidean" ?
      euclidean(needle, row) :
      method === "manhattan" ? manhattan(needle, row) :
      1 - cosine(needle, row);
    return { index, distance };
  }).sort((a, b) => a.distance - b.distance ||
    a.index - b.index).slice(0, limit);
}
export function sparse(raw) {
  object(raw, "sparse vector");
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    identifier(key, "sparse dimension");
    if (value !== 0) result[key] = finite(value);
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) =>
    a.localeCompare(b)));
}
export function sparseDot(first, second) {
  const a = sparse(first), b = sparse(second);
  let result = 0;
  for (const [key, value] of Object.entries(a)) {
    result += value * (b[key] ?? 0);
  }
  return result;
}
export function sparseNorm(raw) {
  const values = Object.values(sparse(raw));
  return Math.sqrt(values.reduce((sum, value) =>
    sum + value * value, 0));
}
export function sparseCosine(first, second) {
  const denominator = sparseNorm(first) * sparseNorm(second);
  return denominator ? sparseDot(first, second) / denominator : 0;
}
export function termVector(input) {
  const tokens = tokenizeText(input);
  const frequencies = {};
  for (const token of tokens) {
    if (!/^[a-z][a-z0-9_.-]*$/.test(token)) continue;
    frequencies[token] = (frequencies[token] ?? 0) + 1;
  }
  return sparse(frequencies);
}
export function sparseToDense(vector, vocabulary) {
  const input = sparse(vector);
  const terms = boundedArray(vocabulary, 2048).map(identifier);
  assert(new Set(terms).size === terms.length, "E_VECTOR_DUP",
    "Repeated dimension");
  return terms.map(term => input[term] ?? 0);
}
export function denseToSparse(vector, vocabulary) {
  const values = dense(vector);
  const keys = boundedArray(vocabulary, 2048).map(identifier);
  sameSize(values, keys);
  const result = {};
  values.forEach((value, index) => {
    if (value) result[keys[index]] = value;
  });
  return sparse(result);
}
export function normalizeSparse(raw) {
  const input = sparse(raw);
  const magnitude = sparseNorm(input);
  if (!magnitude) return input;
  return sparse(Object.fromEntries(Object.entries(input)
    .map(([key, value]) => [key, value / magnitude])));
}
export function overlapCoefficients(first, second) {
  const a = sparse(first), b = sparse(second);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const intersection = Object.keys(a).filter(key =>
    Object.hasOwn(b, key)).length;
  const union = keys.size;
  return {
    common: intersection,
    union,
    jaccard: union ? intersection / union : 1,
    cosine: sparseCosine(a, b),
  };
}
export function projectedSimilarity(texts, query, limit = 20) {
  const samples = boundedArray(texts, 512);
  const vector = termVector(query);
  const results = samples.map((input, index) => ({
    index, score: sparseCosine(vector, termVector(input)),
  })).sort((a, b) => b.score - a.score || a.index - b.index);
  return results.slice(0, integer(limit, 1, 512));
}
