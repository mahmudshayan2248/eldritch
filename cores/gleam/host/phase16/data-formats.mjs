// Bounded offline CSV, NDJSON, JSONL and key-value interchange. No file reads.
import { assert, boundedArray, digest, integer, object,
  safeClone, text } from "./primitives.mjs";

export function normalizeDialect(raw = {}) {
  object(raw);
  const delimiter = raw.delimiter ?? ",";
  const quote = raw.quote ?? '"';
  const newline = raw.newline ?? "\n";
  assert(typeof delimiter === "string" && delimiter.length === 1 &&
    !["\r", "\n", quote].includes(delimiter), "E_DIALECT",
    "Delimiter must be a single ordinary character");
  assert(quote === '"' || quote === "'", "E_DIALECT",
    "Unsupported quote character");
  assert(newline === "\n" || newline === "\r\n", "E_DIALECT",
    "Unsupported line ending");
  return { delimiter, quote, newline };
}
export function parseCsv(input, options = {}) {
  const source = text(input, 262144, "CSV text");
  const dialect = normalizeDialect(options);
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  let afterQuote = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === dialect.quote) {
        if (source[i + 1] === dialect.quote) {
          value += char;
          i++;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else value += char;
      continue;
    }
    if (afterQuote && char !== dialect.delimiter &&
      char !== "\r" && char !== "\n") {
      throw Error("Unexpected character following quoted CSV field");
    }
    if (!afterQuote && char === dialect.quote && value.length === 0) {
      quoted = true;
      continue;
    }
    if (char === dialect.delimiter) {
      row.push(value);
      value = "";
      afterQuote = false;
      continue;
    }
    if (char === "\r" || char === "\n") {
      row.push(value);
      rows.push(row);
      assert(rows.length <= 2048, "E_CSV_ROWS", "CSV row cap exceeded");
      row = [];
      value = "";
      afterQuote = false;
      if (char === "\r" && source[i + 1] === "\n") i++;
      continue;
    }
    value += char;
  }
  assert(!quoted, "E_CSV_QUOTE", "Unclosed CSV quote");
  if (row.length || value.length || afterQuote) {
    row.push(value);
    rows.push(row);
  }
  assert(rows.length <= 2048, "E_CSV_ROWS", "CSV row cap exceeded");
  assert(rows.every(row => row.length <= 256), "E_CSV_COLUMNS",
    "CSV column cap exceeded");
  return rows;
}
export function escapeCsv(value, dialect) {
  const source = String(value ?? "");
  if (source.includes(dialect.delimiter) ||
    source.includes(dialect.quote) ||
    source.includes("\n") || source.includes("\r")) {
    return dialect.quote +
      source.split(dialect.quote).join(dialect.quote + dialect.quote) +
      dialect.quote;
  }
  return source;
}
export function writeCsv(rows, options = {}) {
  const dialect = normalizeDialect(options);
  const source = boundedArray(rows, 2048).map(row =>
    boundedArray(row, 256).map(value => {
      assert(value === null || typeof value === "string" ||
        typeof value === "number" || typeof value === "boolean",
      "E_CSV_VALUE", "Unsupported cell");
      return escapeCsv(value, dialect);
    }).join(dialect.delimiter));
  const result = source.join(dialect.newline);
  return text(result, 262144, "CSV output");
}
export function csvToObjects(input, options = {}) {
  const rows = parseCsv(input, options);
  if (!rows.length) return [];
  const header = rows[0];
  assert(header.length > 0 && header.every(Boolean),
    "E_CSV_HEADER", "Invalid CSV headings");
  assert(new Set(header).size === header.length, "E_CSV_HEADER",
    "Duplicate CSV heading");
  assert(header.every(name => !["__proto__", "prototype",
    "constructor"].includes(name)), "E_CSV_HEADER",
  "Unsafe CSV heading");
  return rows.slice(1).map((row, index) => {
    assert(row.length === header.length, "E_CSV_WIDTH",
      "Row " + index + " has mismatched column count");
    return Object.fromEntries(header.map((name, i) => [name, row[i]]));
  });
}
export function objectsToCsv(records, columns = null) {
  const rows = boundedArray(records, 2048).map(row =>
    safeClone(object(row)));
  const keys = columns === null ?
    [...new Set(rows.flatMap(row => Object.keys(row)))].sort() :
    boundedArray(columns, 256).map(value => text(value, 128));
  return writeCsv([keys, ...rows.map(row => keys.map(key =>
    row[key] === undefined ? "" : row[key]))]);
}
export function parseJsonLines(input) {
  const source = text(input, 262144);
  const rows = source.split(/\r?\n/u).filter(Boolean);
  assert(rows.length <= 2048, "E_NDJSON_ROWS",
    "Too many JSON lines");
  return rows.map((line, index) => {
    try { return safeClone(JSON.parse(line)); }
    catch (error) { throw new Error("Invalid JSON line " + (index + 1)); }
  });
}
export function writeJsonLines(raw) {
  const rows = boundedArray(raw, 2048).map(safeClone);
  return text(rows.map(item => JSON.stringify(item)).join("\n"),
    262144, "JSON Lines");
}
export function parseProperties(input) {
  const source = text(input, 32768);
  const output = {};
  const lines = source.split(/\r?\n/u);
  assert(lines.length <= 512, "E_PROPERTIES",
    "Too many property lines");
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const position = trimmed.indexOf("=");
    assert(position > 0, "E_PROPERTIES",
      "Invalid key-value syntax at line " + (index + 1));
    const key = trimmed.slice(0, position).trim();
    const value = trimmed.slice(position + 1).trim();
    assert(/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(key),
      "E_PROPERTIES", "Invalid property name");
    assert(!Object.hasOwn(output, key), "E_PROPERTIES_DUP",
      "Duplicate property");
    assert(!["__proto__", "prototype", "constructor"].includes(key),
      "E_PROPERTIES", "Unsafe property name");
    output[key] = value;
  }
  return output;
}
export function writeProperties(raw) {
  const obj = safeClone(object(raw));
  const lines = [];
  for (const [key, value] of Object.entries(obj).sort(([a], [b]) =>
    a.localeCompare(b))) {
    assert(/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(key),
      "E_PROPERTIES", "Invalid property");
    assert(typeof value === "string" && !/[\r\n]/.test(value),
      "E_PROPERTIES", "Property value must be single line");
    lines.push(key + "=" + value);
  }
  return lines.join("\n");
}
export function parseDelimitedNumbers(input, separator = ",") {
  const source = text(input, 32768);
  assert(separator === "," || separator === ";" ||
    separator === "\t", "E_DELIMITER", "Invalid numeric delimiter");
  const values = source.split(separator);
  assert(values.length <= 2048, "E_NUMBERS", "Numeric field cap");
  return values.map((entry, index) => {
    assert(entry.trim().length > 0 && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(entry.trim()),
      "E_NUMBER_PARSE", "Invalid numeric field at " + index);
    const parsed = Number(entry.trim());
    assert(Number.isFinite(parsed), "E_NUMBER_PARSE",
      "Nonfinite parsed number");
    return parsed;
  });
}
export function summarizeFormat(input, format) {
  const source = text(input, 262144);
  const kind = text(format, 32);
  let parsed;
  if (kind === "csv") parsed = parseCsv(source);
  else if (kind === "jsonl") parsed = parseJsonLines(source);
  else if (kind === "properties") parsed = parseProperties(source);
  else throw Error("Unsupported inspection format");
  return { format: kind, records: Array.isArray(parsed) ?
    parsed.length : Object.keys(parsed).length,
    bytes: Buffer.byteLength(source),
    fingerprint: digest(parsed), parsed };
}
export function previewFormatConversion(source, from, to) {
  const input = text(source, 262144);
  const original = summarizeFormat(input, from);
  const target = to === "jsonl" && from === "csv" ?
    writeJsonLines(csvToObjects(input)) :
    to === "csv" && from === "jsonl" ?
      objectsToCsv(parseJsonLines(input)) :
    to === from ? input : null;
  assert(target !== null, "E_FORMAT_CONVERSION",
    "Unsupported lossless conversion");
  return { from, to,
    original: original.fingerprint,
    converted: target,
    byteSize: Buffer.byteLength(target),
    writtenToDisk: false,
  };
}
