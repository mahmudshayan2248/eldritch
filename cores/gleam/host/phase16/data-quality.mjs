// Offline table-quality reports; fixes are previews and never write source data.
import {
  assert, boundedArray, compare, digest, finite, integer,
  isPlain, object, safeClone, text,
} from "./primitives.mjs";
import { normalizeRows, fields, validateUniqueKey } from "./tables.mjs";
import { mean, median, mode, quantile } from "./statistics.mjs";

export function inferColumnType(values) {
  const nonnull = values.filter(v => v !== null && v !== undefined);
  if (!nonnull.length) return "unknown";
  if (nonnull.every(v => typeof v === "number" && Number.isFinite(v))) {
    return "number";
  }
  if (nonnull.every(v => typeof v === "string")) return "string";
  if (nonnull.every(v => typeof v === "boolean")) return "boolean";
  if (nonnull.every(v => Array.isArray(v))) return "array";
  if (nonnull.every(v => isPlain(v))) return "object";
  return "mixed";
}
export function columnProfile(rows, column) {
  const source = normalizeRows(rows);
  const key = text(column, 128);
  const values = source.map(row => row[key]);
  const present = values.filter(v => v !== null && v !== undefined);
  const type = inferColumnType(present);
  const samples = [...new Set(present.map(v => JSON.stringify(v)))]
    .slice(0, 10).map(v => JSON.parse(v));
  const minimum = type === "number" && present.length ?
    Math.min(...present) : null;
  const maximum = type === "number" && present.length ?
    Math.max(...present) : null;
  return {
    column: key, rows: source.length,
    present: present.length,
    missing: values.length - present.length,
    nulls: values.filter(v => v === null).length,
    absent: source.filter(row => !Object.hasOwn(row, key)).length,
    unique: new Set(present.map(v => JSON.stringify(v))).size,
    type, examples: samples, minimum, maximum,
    mean: type === "number" ? mean(present) : null,
    median: type === "number" ? median(present) : null,
  };
}
export function datasetProfile(rows) {
  const source = normalizeRows(rows);
  return {
    rows: source.length,
    columns: fields(source).length,
    profiles: fields(source).map(column => columnProfile(source, column)),
    fingerprint: digest(source),
  };
}
export function findMissing(rows) {
  const source = normalizeRows(rows);
  const columns = fields(source);
  const result = [];
  for (const [index, row] of source.entries()) {
    const missing = columns.filter(column =>
      !Object.hasOwn(row, column) || row[column] === null);
    if (missing.length) result.push({ row: index, missing });
  }
  return result;
}
export function findDuplicates(rows, columns = null) {
  const source = normalizeRows(rows);
  const keys = columns === null ? fields(source) :
    boundedArray(columns, 128);
  return validateUniqueKey(source, keys).duplicates;
}
export function validateColumn(rows, rule) {
  const source = normalizeRows(rows);
  object(rule);
  const column = text(rule.column, 128);
  const required = rule.required === true;
  const type = rule.type ?? null;
  const allowed = rule.allowed ?? null;
  if (allowed !== null) boundedArray(allowed, 256);
  const minimum = rule.minimum;
  const maximum = rule.maximum;
  const pattern = rule.pattern ?? null;
  if (pattern !== null) {
    assert(typeof pattern === "string" &&
      pattern.length <= 128 && /^[a-zA-Z0-9^$.[\]_\-+*?\\]+$/.test(pattern),
    "E_QUALITY_PATTERN", "Unsafe column regex");
  }
  const failed = [];
  for (const [index, row] of source.entries()) {
    const value = row[column];
    if (value === undefined || value === null) {
      if (required) failed.push({ row: index, reason: "missing" });
      continue;
    }
    if (type !== null && inferColumnType([value]) !== type) {
      failed.push({ row: index, reason: "type" });
      continue;
    }
    if (allowed !== null &&
      !allowed.some(item => JSON.stringify(item) === JSON.stringify(value))) {
      failed.push({ row: index, reason: "allowed" });
    }
    if (typeof value === "number" &&
      minimum !== undefined && value < minimum) {
      failed.push({ row: index, reason: "minimum" });
    }
    if (typeof value === "number" &&
      maximum !== undefined && value > maximum) {
      failed.push({ row: index, reason: "maximum" });
    }
    if (typeof value === "string" && pattern !== null &&
      !new RegExp(pattern, "u").test(value.slice(0, 2048))) {
      failed.push({ row: index, reason: "pattern" });
    }
  }
  return { column, valid: failed.length === 0,
    failed, checked: source.length };
}
export function validateSchema(rows, rules) {
  const items = boundedArray(rules, 128);
  const reports = items.map(rule => validateColumn(rows, rule));
  return {
    valid: reports.every(report => report.valid),
    failures: reports.reduce((count, report) =>
      count + report.failed.length, 0),
    reports,
  };
}
export function previewImpute(rows, column, method = "median") {
  const source = normalizeRows(rows);
  const key = text(column, 128);
  assert(["mean", "median", "mode", "constant"].includes(method),
    "E_IMPUTE", "Unsupported imputation strategy");
  const values = source.map(row => row[key]).filter(v =>
    v !== undefined && v !== null);
  let fill = null;
  if (method === "mean") {
    assert(values.every(v => typeof v === "number"),
      "E_IMPUTE", "Mean requires numeric data");
    fill = mean(values);
  } else if (method === "median") {
    assert(values.every(v => typeof v === "number"),
      "E_IMPUTE", "Median requires numeric data");
    fill = median(values);
  } else if (method === "mode") {
    const counts = new Map();
    for (const value of values) {
      const label = JSON.stringify(value);
      const prior = counts.get(label) ?? { value, count: 0 };
      prior.count++;
      counts.set(label, prior);
    }
    fill = [...counts.values()].sort((a, b) => b.count - a.count ||
      JSON.stringify(a.value).localeCompare(JSON.stringify(b.value)))
      [0]?.value ?? null;
  } else {
    fill = null;
  }
  const next = source.map(row => row[key] === null ||
    row[key] === undefined ? { ...row, [key]: fill } : row);
  return { previewOnly: true, rows: next, filled: next.filter((row, i) =>
    source[i][key] !== row[key]).length, fill };
}
export function outlierReport(rows, column, multiplier = 1.5) {
  const source = normalizeRows(rows);
  const key = text(column, 128);
  const values = source.map((row, index) => ({
    index, value: row[key],
  })).filter(row => typeof row.value === "number" &&
    Number.isFinite(row.value));
  if (values.length < 4) return { outliers: [], low: null, high: null };
  const sample = values.map(row => row.value);
  const q1 = quantile(sample, 0.25);
  const q3 = quantile(sample, 0.75);
  const margin = (q3 - q1) * finite(multiplier);
  const low = q1 - margin;
  const high = q3 + margin;
  return {
    low, high,
    outliers: values.filter(row => row.value < low ||
      row.value > high),
  };
}
export function referentialCheck(left, right, key, reference) {
  const a = normalizeRows(left);
  const b = normalizeRows(right);
  const from = text(key, 128);
  const to = text(reference, 128);
  const known = new Set(b.map(row => JSON.stringify(row[to] ?? null)));
  const violations = a.map((row, index) => ({ row: index,
    value: row[from] ?? null })).filter(row =>
    !known.has(JSON.stringify(row.value)));
  return { valid: violations.length === 0, violations };
}
export function schemaDrift(first, second) {
  const a = datasetProfile(first);
  const b = datasetProfile(second);
  const old = new Map(a.profiles.map(row => [row.column, row]));
  const next = new Map(b.profiles.map(row => [row.column, row]));
  const added = [...next.keys()].filter(key => !old.has(key));
  const removed = [...old.keys()].filter(key => !next.has(key));
  const changedType = [...next.keys()].filter(key => old.has(key) &&
    old.get(key).type !== next.get(key).type).map(column => ({
    column, before: old.get(column).type, after: next.get(column).type,
  }));
  return { added, removed, changedType,
    compatible: removed.length === 0 && changedType.length === 0 };
}
export function dataQualityGate(rows, rules) {
  const schema = validateSchema(rows, rules);
  const source = normalizeRows(rows);
  return {
    pass: schema.valid,
    rows: source.length,
    failures: schema.failures,
    missingCells: findMissing(source).reduce((sum, row) =>
      sum + row.missing.length, 0),
    fingerprint: digest(source),
    sideEffects: false,
  };
}
