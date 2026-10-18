// Small bounded relational transforms, usable by deterministic workflows.
import {
  assert, boundedArray, compare, deepEqual, finite, getAt, identifier,
  integer, isPlain, object, safeClone, text,
} from "./primitives.mjs";
import { evaluatePredicate } from "./policies.mjs";
import { summarize } from "./statistics.mjs";

export function normalizeRows(raw, limit = 2048) {
  return boundedArray(raw, limit, "rows").map((row, index) =>
    safeClone(object(row, "row " + index)));
}
export function fields(rows) {
  const names = new Set();
  for (const row of normalizeRows(rows)) {
    for (const name of Object.keys(row)) names.add(name);
  }
  return [...names].sort();
}
export function projectRows(rows, selected) {
  const source = normalizeRows(rows);
  const columns = boundedArray(selected, 128, "columns")
    .map(name => text(name, 128, "column name"));
  assert(new Set(columns).size === columns.length, "E_COLUMN_DUP",
    "Duplicate projection field");
  return source.map(row => Object.fromEntries(columns
    .filter(column => Object.hasOwn(row, column))
    .map(column => [column, row[column]])));
}
export function renameColumns(rows, aliases) {
  const source = normalizeRows(rows);
  object(aliases);
  const entries = Object.entries(aliases).map(([from, to]) =>
    [text(from, 128), text(to, 128)]);
  assert(new Set(entries.map(entry => entry[1])).size === entries.length,
    "E_COLUMN_DUP", "Duplicate alias target");
  return source.map(row => {
    const next = {};
    for (const [key, value] of Object.entries(row)) {
      const target = Object.hasOwn(aliases, key) ? aliases[key] : key;
      assert(!Object.hasOwn(next, target), "E_COLUMN_DUP",
        "Rename collides with existing column");
      next[target] = value;
    }
    return next;
  });
}
export function filterRows(rows, predicate) {
  return normalizeRows(rows).filter(row =>
    evaluatePredicate(predicate, row));
}
export function orderRows(rows, keys) {
  const source = normalizeRows(rows);
  const clauses = boundedArray(keys, 16).map(item => {
    object(item);
    const field = text(item.field, 128);
    const direction = item.direction ?? "asc";
    assert(["asc", "desc"].includes(direction), "E_SORT",
      "Sort direction must be asc or desc");
    return { field, direction };
  });
  return source.map((row, index) => ({ row, index })).sort((a, b) => {
    for (const clause of clauses) {
      const left = a.row[clause.field];
      const right = b.row[clause.field];
      const factor = clause.direction === "asc" ? 1 : -1;
      const cmp = left === right ? 0 :
        left == null ? -1 : right == null ? 1 :
        typeof left === "number" && typeof right === "number" ?
          Math.sign(left - right) : compare(left, right);
      if (cmp) return cmp * factor;
    }
    return a.index - b.index;
  }).map(item => item.row);
}
export function distinctRows(rows, columns = null) {
  const source = normalizeRows(rows);
  const keys = columns === null ? fields(source) :
    boundedArray(columns, 128);
  const fingerprints = new Set();
  const results = [];
  for (const row of source) {
    const key = JSON.stringify(keys.map(field => row[field] ?? null));
    if (fingerprints.has(key)) continue;
    fingerprints.add(key);
    results.push(row);
  }
  return results;
}
export function offsetLimit(rows, offset = 0, limit = 100) {
  const source = normalizeRows(rows);
  const start = integer(offset, 0, source.length);
  const count = integer(limit, 0, 2048);
  return source.slice(start, start + count);
}
export function unionRows(first, second, distinct = false) {
  const result = [...normalizeRows(first), ...normalizeRows(second)];
  assert(result.length <= 2048, "E_ROWS", "Union exceeds row limit");
  return distinct ? distinctRows(result) : result;
}
export function intersectRows(first, second) {
  const left = normalizeRows(first);
  const right = normalizeRows(second);
  return left.filter(row => right.some(other => deepEqual(row, other)));
}
export function exceptRows(first, second) {
  const left = normalizeRows(first);
  const right = normalizeRows(second);
  return left.filter(row => !right.some(other => deepEqual(row, other)));
}
export function normalizeJoin(raw) {
  object(raw);
  const leftField = text(raw.leftField, 128);
  const rightField = text(raw.rightField, 128);
  const type = raw.type ?? "inner";
  assert(["inner", "left", "right", "full", "anti", "semi"].includes(type),
    "E_JOIN", "Unsupported join variant");
  return { leftField, rightField, type };
}
export function joinRows(first, second, options) {
  const left = normalizeRows(first, 512);
  const right = normalizeRows(second, 512);
  const config = normalizeJoin(options);
  const output = [];
  const matchedRight = new Set();
  for (const a of left) {
    const matches = right.map((b, index) => ({ b, index }))
      .filter(item => Object.hasOwn(a, config.leftField) &&
        Object.hasOwn(item.b, config.rightField) &&
        deepEqual(a[config.leftField], item.b[config.rightField]));
    for (const item of matches) matchedRight.add(item.index);
    if (config.type === "semi" && matches.length) output.push(a);
    if (config.type === "anti" && !matches.length) output.push(a);
    if (["semi", "anti"].includes(config.type)) continue;
    for (const item of matches) {
      output.push({ left: a, right: item.b });
    }
    if (!matches.length && ["left", "full"].includes(config.type)) {
      output.push({ left: a, right: null });
    }
    assert(output.length <= 2048, "E_JOIN_SIZE", "Join exceeds result cap");
  }
  if (["right", "full"].includes(config.type)) {
    right.forEach((item, index) => {
      if (!matchedRight.has(index)) output.push({ left: null, right: item });
    });
  }
  assert(output.length <= 2048, "E_JOIN_SIZE", "Join exceeds result cap");
  return output;
}
export function groupRows(rows, columns) {
  const source = normalizeRows(rows);
  const keys = boundedArray(columns, 16).map(key => text(key, 128));
  const groups = new Map();
  for (const row of source) {
    const grouping = Object.fromEntries(keys.map(key =>
      [key, Object.hasOwn(row, key) ? row[key] : null]));
    const name = JSON.stringify(grouping);
    if (!groups.has(name)) groups.set(name, { keys: grouping, rows: [] });
    groups.get(name).rows.push(row);
  }
  return [...groups.values()].sort((a, b) =>
    JSON.stringify(a.keys).localeCompare(JSON.stringify(b.keys)));
}
export function aggregateRows(rows, groupKeys, aggregations) {
  const groups = groupRows(rows, groupKeys);
  const metrics = boundedArray(aggregations, 32).map(entry => {
    object(entry);
    const field = text(entry.field, 128);
    const as = text(entry.as ?? entry.field + "_" + entry.op, 128);
    assert(["count", "sum", "avg", "min", "max", "median",
      "first", "last", "distinct"].includes(entry.op),
    "E_AGG", "Unsupported aggregate function");
    return { field, op: entry.op, as };
  });
  assert(new Set(metrics.map(m => m.as)).size === metrics.length,
    "E_AGG_DUP", "Duplicate aggregate column");
  return groups.map(group => {
    const result = { ...group.keys };
    for (const metric of metrics) {
      const values = group.rows.map(row => row[metric.field])
        .filter(value => value !== undefined && value !== null);
      let value;
      if (metric.op === "count") value = values.length;
      else if (metric.op === "distinct") {
        value = new Set(values.map(v => JSON.stringify(v))).size;
      } else if (metric.op === "first") value = values[0] ?? null;
      else if (metric.op === "last") value = values.at(-1) ?? null;
      else if (metric.op === "min") {
        value = values.length ? values.reduce((a, b) =>
          a < b ? a : b) : null;
      } else if (metric.op === "max") {
        value = values.length ? values.reduce((a, b) =>
          a > b ? a : b) : null;
      } else {
        assert(values.every(v => typeof v === "number" && Number.isFinite(v)),
          "E_AGG_NUMBER", "Numeric aggregate received nonfinite value");
        const stats = summarize(values);
        value = metric.op === "sum" ? stats.sum :
          metric.op === "avg" ? stats.mean : stats.median;
      }
      result[metric.as] = value;
    }
    return result;
  });
}
export function windowRank(rows, partitionBy, orderBy) {
  const source = normalizeRows(rows);
  const partitions = groupRows(source, partitionBy);
  const results = [];
  for (const group of partitions) {
    const ranked = orderRows(group.rows, orderBy);
    ranked.forEach((row, index) => {
      results.push({ ...row, _rowNumber: index + 1,
        _partition: group.keys });
    });
  }
  return results;
}
export function pivotRows(rows, rowKey, columnKey, valueKey,
  aggregation = "sum") {
  const source = normalizeRows(rows);
  for (const name of [rowKey, columnKey, valueKey]) text(name, 128);
  assert(["sum", "count", "min", "max"].includes(aggregation),
    "E_PIVOT", "Unsupported pivot aggregation");
  const map = new Map();
  for (const row of source) {
    const key = JSON.stringify(row[rowKey] ?? null);
    const column = String(row[columnKey] ?? "");
    assert(column.length <= 128 && !["__proto__", "constructor",
      "prototype"].includes(column), "E_PIVOT", "Invalid pivot column");
    if (!map.has(key)) map.set(key, { [rowKey]: row[rowKey] ?? null });
    const output = map.get(key);
    const value = finite(row[valueKey] ?? 0, "pivot value");
    const current = output[column];
    if (aggregation === "count") output[column] = (current ?? 0) + 1;
    else if (aggregation === "sum") output[column] = (current ?? 0) + value;
    else if (aggregation === "min") output[column] =
      current === undefined ? value : Math.min(value, current);
    else output[column] =
      current === undefined ? value : Math.max(value, current);
  }
  return [...map.values()];
}
export function reshapeRows(rows, fieldsToUnpivot, variable = "variable",
  value = "value") {
  const source = normalizeRows(rows);
  const columns = boundedArray(fieldsToUnpivot, 64);
  const result = [];
  for (const row of source) {
    const common = Object.fromEntries(Object.entries(row)
      .filter(([key]) => !columns.includes(key)));
    for (const field of columns) {
      result.push({ ...common, [variable]: field,
        [value]: row[field] ?? null });
      assert(result.length <= 2048, "E_UNPIVOT", "Too many reshaped rows");
    }
  }
  return result;
}
export function validateUniqueKey(rows, columns) {
  const source = normalizeRows(rows);
  const keys = boundedArray(columns, 32);
  const seen = new Map();
  const duplicates = [];
  source.forEach((row, index) => {
    const id = JSON.stringify(keys.map(key => row[key] ?? null));
    if (seen.has(id)) duplicates.push({
      firstIndex: seen.get(id), repeatedIndex: index,
      values: keys.map(key => row[key] ?? null),
    });
    else seen.set(id, index);
  });
  return { unique: duplicates.length === 0, duplicates };
}
