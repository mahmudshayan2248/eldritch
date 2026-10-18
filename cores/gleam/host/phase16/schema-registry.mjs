// Structural schema registry for bounded, versioned offline data contracts.
// This registry cannot execute validators, import modules or modify persistent data.
import {
  assert, boundedArray, deepEqual, digest, identifier,
  integer, isPlain, object, safeClone, text,
} from "./primitives.mjs";

const TYPES = new Set(["string", "number", "integer", "boolean",
  "null", "object", "array", "any"]);
const FORMATS = new Set(["identifier", "sha256", "uri-reference",
  "date-time-utc", "plain-text"]);

export function normalizeField(raw, depth = 0) {
  object(raw, "schema field");
  assert(depth <= 12, "E_SCHEMA_DEPTH", "Schema too deeply nested");
  const type = text(raw.type, 32);
  assert(TYPES.has(type), "E_SCHEMA_TYPE", "Unsupported type");
  const optional = raw.optional === true;
  const nullable = raw.nullable === true;
  const description = text(raw.description ?? "", 1024);
  const constraints = {};
  if (raw.minimum !== undefined) {
    assert(typeof raw.minimum === "number" &&
      Number.isFinite(raw.minimum), "E_SCHEMA_MIN",
    "Minimum constraint must be finite");
    constraints.minimum = raw.minimum;
  }
  if (raw.maximum !== undefined) {
    assert(typeof raw.maximum === "number" &&
      Number.isFinite(raw.maximum), "E_SCHEMA_MAX",
    "Maximum constraint must be finite");
    constraints.maximum = raw.maximum;
  }
  if (constraints.minimum !== undefined &&
      constraints.maximum !== undefined) {
    assert(constraints.minimum <= constraints.maximum,
      "E_SCHEMA_RANGE", "Minimum exceeds maximum");
  }
  if (raw.minLength !== undefined) {
    constraints.minLength = integer(raw.minLength, 0, 32768);
  }
  if (raw.maxLength !== undefined) {
    constraints.maxLength = integer(raw.maxLength, 0, 32768);
  }
  if (constraints.minLength !== undefined &&
      constraints.maxLength !== undefined) {
    assert(constraints.minLength <= constraints.maxLength,
      "E_SCHEMA_RANGE", "Invalid string bounds");
  }
  if (raw.format !== undefined) {
    assert(FORMATS.has(raw.format), "E_SCHEMA_FORMAT",
      "Unsupported string format");
    constraints.format = raw.format;
  }
  if (raw.enum !== undefined) {
    constraints.enum = boundedArray(raw.enum, 128)
      .map(item => safeClone(item));
    assert(constraints.enum.length > 0, "E_SCHEMA_ENUM",
      "Enumeration cannot be empty");
  }
  if (raw.items !== undefined) {
    assert(type === "array", "E_SCHEMA_ITEMS",
      "Array item contract on non-array field");
    constraints.items = normalizeField(raw.items, depth + 1);
  }
  if (raw.fields !== undefined) {
    assert(type === "object", "E_SCHEMA_FIELDS",
      "Nested fields require object type");
    const fields = object(raw.fields);
    assert(Object.keys(fields).length <= 128, "E_SCHEMA_FIELDS",
      "Too many nested fields");
    constraints.fields = Object.fromEntries(
      Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))
        .map(([name, definition]) => {
          identifier(name, "schema field name");
          return [name, normalizeField(definition, depth + 1)];
        }));
    constraints.additional = raw.additional === true;
  }
  return { type, optional, nullable, description, constraints };
}
export function normalizeSchema(raw) {
  object(raw, "schema");
  const id = identifier(raw.id);
  const version = integer(raw.version, 1, 1_000_000);
  const title = text(raw.title ?? id, 512);
  const fields = object(raw.fields);
  assert(Object.keys(fields).length <= 128, "E_SCHEMA_FIELDS",
    "Schema has too many fields");
  const normalized = {};
  for (const key of Object.keys(fields).sort()) {
    identifier(key, "schema key");
    normalized[key] = normalizeField(fields[key]);
  }
  return {
    id, version, title, fields: normalized,
    additional: raw.additional === true,
    fingerprint: digest({ id, version, fields: normalized,
      additional: raw.additional === true }),
  };
}
function typeMatches(value, type) {
  if (type === "any") return true;
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isPlain(value);
  if (type === "integer") return Number.isSafeInteger(value);
  if (type === "number") {
    return typeof value === "number" && Number.isFinite(value);
  }
  return typeof value === type;
}
function formatMatches(value, format) {
  if (format === "identifier") return /^[a-z][a-z0-9_.-]*$/.test(value);
  if (format === "sha256") return /^[a-f0-9]{64}$/.test(value);
  if (format === "date-time-utc") {
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) &&
      Number.isFinite(Date.parse(value));
  }
  if (format === "uri-reference") return value.length > 0 &&
    !/[\s<>]/.test(value) && !value.startsWith("javascript:");
  if (format === "plain-text") return !/[\x00-\x08\x0E-\x1F]/.test(value);
  return false;
}
function inspectValue(value, field, path, findings, depth) {
  assert(depth <= 12, "E_SCHEMA_DEPTH", "Schema validation too deep");
  if (value === undefined) {
    if (!field.optional) findings.push({ path, code: "required" });
    return;
  }
  if (value === null && field.nullable) return;
  if (!typeMatches(value, field.type)) {
    findings.push({ path, code: "type", expected: field.type });
    return;
  }
  const limits = field.constraints;
  if (limits.enum && !limits.enum.some(item => deepEqual(item, value))) {
    findings.push({ path, code: "enum" });
  }
  if (typeof value === "number") {
    if (limits.minimum !== undefined && value < limits.minimum) {
      findings.push({ path, code: "minimum" });
    }
    if (limits.maximum !== undefined && value > limits.maximum) {
      findings.push({ path, code: "maximum" });
    }
  }
  if (typeof value === "string") {
    if (limits.minLength !== undefined && value.length < limits.minLength) {
      findings.push({ path, code: "min-length" });
    }
    if (limits.maxLength !== undefined && value.length > limits.maxLength) {
      findings.push({ path, code: "max-length" });
    }
    if (limits.format && !formatMatches(value, limits.format)) {
      findings.push({ path, code: "format", expected: limits.format });
    }
  }
  if (Array.isArray(value)) {
    if (limits.minimum !== undefined && value.length < limits.minimum) {
      findings.push({ path, code: "min-items" });
    }
    if (limits.maximum !== undefined && value.length > limits.maximum) {
      findings.push({ path, code: "max-items" });
    }
    if (limits.items) {
      value.forEach((item, index) => inspectValue(item, limits.items,
        [...path, String(index)], findings, depth + 1));
    }
  }
  if (isPlain(value) && limits.fields) {
    for (const [name, child] of Object.entries(limits.fields)) {
      inspectValue(value[name], child, [...path, name],
        findings, depth + 1);
    }
    if (!limits.additional) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(limits.fields, key)) {
          findings.push({ path: [...path, key], code: "extra-field" });
        }
      }
    }
  }
  assert(findings.length <= 4096, "E_SCHEMA_FINDINGS",
    "Excessive schema errors");
}
export function validateAgainstSchema(rawSchema, rawDocument) {
  const schema = normalizeSchema(rawSchema);
  const document = safeClone(object(rawDocument, "schema document"));
  const findings = [];
  for (const [name, field] of Object.entries(schema.fields)) {
    inspectValue(document[name], field, [name], findings, 0);
  }
  if (!schema.additional) {
    for (const key of Object.keys(document)) {
      if (!Object.hasOwn(schema.fields, key)) {
        findings.push({ path: [key], code: "extra-field" });
      }
    }
  }
  return { valid: findings.length === 0,
    id: schema.id, version: schema.version,
    findings, fingerprint: digest(document),
    changesMade: false };
}
export function normalizeRegistry(raw) {
  const entries = boundedArray(raw, 256).map(normalizeSchema);
  const versions = new Set();
  for (const entry of entries) {
    const key = entry.id + "@" + entry.version;
    assert(!versions.has(key), "E_SCHEMA_DUP",
      "Duplicate schema version");
    versions.add(key);
  }
  return entries.sort((a, b) => a.id.localeCompare(b.id) ||
    a.version - b.version);
}
export function lookupSchema(raw, id, version = null) {
  const registry = normalizeRegistry(raw);
  const key = identifier(id);
  const matches = registry.filter(item => item.id === key);
  if (version !== null) {
    const wanted = integer(version, 1, 1_000_000);
    return matches.find(item => item.version === wanted) ?? null;
  }
  return matches.at(-1) ?? null;
}
export function schemaCompatibility(before, after) {
  const a = normalizeSchema(before);
  const b = normalizeSchema(after);
  assert(a.id === b.id, "E_SCHEMA_ID",
    "Cannot compare unrelated schemas");
  const removed = Object.keys(a.fields)
    .filter(key => !Object.hasOwn(b.fields, key));
  const addedRequired = Object.entries(b.fields)
    .filter(([key, value]) => !Object.hasOwn(a.fields, key) &&
      !value.optional).map(([key]) => key);
  const changed = Object.keys(a.fields)
    .filter(key => Object.hasOwn(b.fields, key) &&
      digest(a.fields[key]) !== digest(b.fields[key]));
  const restrictedAdditional = a.additional && !b.additional;
  return {
    id: a.id,
    fromVersion: a.version, toVersion: b.version,
    removed, addedRequired, changed, restrictedAdditional,
    backwardCompatible: !removed.length && !addedRequired.length &&
      !changed.length && !restrictedAdditional,
    requiresMigrationReview: removed.length > 0 ||
      addedRequired.length > 0 || changed.length > 0 ||
      restrictedAdditional,
    automaticMigration: false,
  };
}
export function migrationPreview(rawDocument, before, after) {
  const current = validateAgainstSchema(before, rawDocument);
  const compatibility = schemaCompatibility(before, after);
  const target = validateAgainstSchema(after, rawDocument);
  return {
    sourceValid: current.valid,
    targetValid: target.valid,
    changesRequired: !target.valid,
    findings: target.findings,
    compatibility,
    migrated: false, persisted: false,
  };
}
export function registryDiagnostics(raw) {
  const registry = normalizeRegistry(raw);
  const ids = [...new Set(registry.map(item => item.id))].sort();
  return {
    registeredSchemas: registry.length,
    families: ids.length,
    versions: ids.map(id => ({
      id, versions: registry.filter(item => item.id === id)
        .map(item => item.version),
    })),
    fingerprint: digest(registry),
    dynamicCodeExecution: false,
  };
}
export function describeSchema(raw) {
  const schema = normalizeSchema(raw);
  const required = Object.entries(schema.fields)
    .filter(([, field]) => !field.optional).map(([name]) => name);
  const optional = Object.entries(schema.fields)
    .filter(([, field]) => field.optional).map(([name]) => name);
  return { id: schema.id, version: schema.version,
    required, optional, allowsAdditional: schema.additional,
    fingerprint: schema.fingerprint };
}
