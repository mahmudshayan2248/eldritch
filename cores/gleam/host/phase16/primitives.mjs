// Offline, deterministic primitives for bounded ELDRITCH task processing.
// No arbitrary execution, filesystem I/O, credential access or network activity.
import { createHash } from "node:crypto";

export const LIMITS = Object.freeze({
  maxBytes: 262144,
  maxArray: 2048,
  maxDepth: 24,
  maxNodes: 8192,
  maxInstructions: 256,
  maxText: 32768,
  maxRecords: 2048,
  maxSteps: 128,
  maxFields: 256,
  maxOutputBytes: 524288,
});

export function fail(code, message, detail) {
  const error = new Error(message);
  error.code = code;
  if (detail !== undefined) error.detail = detail;
  return error;
}
export function assert(condition, code, message) {
  if (!condition) throw fail(code, message);
}
export function isPlain(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null);
}
export function finite(value, label = "number") {
  assert(typeof value === "number" && Number.isFinite(value),
    "E_NUMBER", label + " must be finite");
  return value;
}
export function integer(value, minimum = Number.MIN_SAFE_INTEGER,
  maximum = Number.MAX_SAFE_INTEGER, label = "integer") {
  assert(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    "E_INTEGER", label + " out of bounds");
  return value;
}
export function text(value, maximum = LIMITS.maxText, label = "text") {
  assert(typeof value === "string" && value.length <= maximum,
    "E_TEXT", label + " must be bounded text");
  return value;
}
export function identifier(value, label = "identifier") {
  text(value, 96, label);
  assert(/^[a-z][a-z0-9_.-]*$/.test(value), "E_IDENTIFIER",
    label + " requires a stable lowercase identifier");
  return value;
}
export function boundedArray(value, maximum = LIMITS.maxArray, label = "array") {
  assert(Array.isArray(value) && value.length <= maximum,
    "E_ARRAY", label + " exceeds limit or is not an array");
  return value;
}
export function object(value, label = "object") {
  assert(isPlain(value), "E_OBJECT", label + " must be a plain object");
  return value;
}
export function safeClone(value) {
  const stack = [{ value, depth: 0 }];
  const seen = new WeakSet();
  let nodes = 0;
  while (stack.length) {
    const next = stack.pop();
    nodes++;
    assert(nodes <= LIMITS.maxNodes, "E_SIZE", "Document node limit exceeded");
    assert(next.depth <= LIMITS.maxDepth, "E_DEPTH",
      "Document nesting depth exceeded");
    const v = next.value;
    if (v === null || typeof v === "boolean" ||
        typeof v === "string" || typeof v === "number") {
      if (typeof v === "string") text(v);
      if (typeof v === "number") finite(v);
      continue;
    }
    assert(typeof v === "object" && v !== null, "E_TYPE",
      "Document must contain JSON-compatible values");
    assert(!seen.has(v), "E_CYCLE", "Document contains shared or cyclic nodes");
    seen.add(v);
    if (Array.isArray(v)) {
      boundedArray(v);
      for (let i = v.length - 1; i >= 0; i--) {
        assert(Object.hasOwn(v, i), "E_SPARSE", "Sparse arrays rejected");
        stack.push({ value: v[i], depth: next.depth + 1 });
      }
      continue;
    }
    object(v);
    const keys = Object.keys(v);
    assert(keys.length <= LIMITS.maxFields, "E_FIELDS",
      "Document field count exceeded");
    for (const key of keys) {
      text(key, 128, "field");
      assert(!["__proto__", "prototype", "constructor"].includes(key),
        "E_FIELD", "Reserved object key rejected");
      stack.push({ value: v[key], depth: next.depth + 1 });
    }
  }
  const encoded = JSON.stringify(value);
  assert(Buffer.byteLength(encoded) <= LIMITS.maxBytes, "E_SIZE",
    "Document exceeds maximum byte size");
  return JSON.parse(encoded);
}
export function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map(stable).join(",") + "]";
  }
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
}
export function digest(value) {
  return createHash("sha256").update(stable(safeClone(value))).digest("hex");
}
export function deepEqual(a, b) {
  return stable(safeClone(a)) === stable(safeClone(b));
}
export function compare(a, b) {
  const left = stable(safeClone(a));
  const right = stable(safeClone(b));
  return left < right ? -1 : left > right ? 1 : 0;
}
export function pathSegments(path) {
  if (Array.isArray(path)) {
    boundedArray(path, 32, "path");
    return path.map(segment => {
      assert(typeof segment === "string" ||
        (Number.isSafeInteger(segment) && segment >= 0),
      "E_PATH", "Invalid segment");
      const s = String(segment);
      assert(!["__proto__", "prototype", "constructor"].includes(s),
        "E_PATH", "Reserved segment");
      return s;
    });
  }
  text(path, 512, "path");
  assert(path === "" || path.startsWith("/"), "E_PATH",
    "Use JSON Pointer starting with /");
  return path === "" ? [] : path.slice(1).split("/").map(segment => {
    assert(!/~(?![01])/.test(segment), "E_PATH", "Invalid pointer escaping");
    const part = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    assert(!["__proto__", "prototype", "constructor"].includes(part),
      "E_PATH", "Reserved segment");
    return part;
  });
}
export function getAt(document, path, missing = undefined) {
  let current = document;
  for (const segment of pathSegments(path)) {
    if (current === null || typeof current !== "object" ||
        !Object.hasOwn(current, segment)) return missing;
    current = current[segment];
  }
  return current;
}
export function hasAt(document, path) {
  return getAt(document, path, Symbol.for("eldritch.missing")) !==
    Symbol.for("eldritch.missing");
}
export function setAt(document, path, value, options = {}) {
  const result = safeClone(document);
  const parts = pathSegments(path);
  if (!parts.length) return safeClone(value);
  let parent = result;
  for (const part of parts.slice(0, -1)) {
    assert(parent !== null && typeof parent === "object" &&
      Object.hasOwn(parent, part), "E_PATH", "Path parent missing");
    parent = parent[part];
  }
  const key = parts.at(-1);
  object(options);
  assert(parent !== null && typeof parent === "object" &&
    (Array.isArray(parent) || isPlain(parent)), "E_PATH",
    "Destination parent is not an object");
  if (options.existingOnly) {
    assert(Object.hasOwn(parent, key), "E_PATH", "Value must exist");
  }
  if (Array.isArray(parent)) {
    const index = Number(key);
    assert(Number.isSafeInteger(index) && index >= 0 &&
      index <= parent.length, "E_INDEX", "Invalid array index");
    assert(index < parent.length || options.append === true, "E_INDEX",
      "Cannot create array gap");
    parent[index] = safeClone(value);
  } else {
    parent[key] = safeClone(value);
  }
  return safeClone(result);
}
export function removeAt(document, path) {
  const result = safeClone(document);
  const parts = pathSegments(path);
  assert(parts.length > 0, "E_PATH", "Cannot remove document root");
  let parent = result;
  for (const part of parts.slice(0, -1)) {
    assert(parent && typeof parent === "object" &&
      Object.hasOwn(parent, part), "E_PATH", "Missing path");
    parent = parent[part];
  }
  const key = parts.at(-1);
  assert(parent && typeof parent === "object" &&
    Object.hasOwn(parent, key), "E_PATH", "Missing leaf");
  if (Array.isArray(parent)) {
    const i = Number(key);
    assert(Number.isSafeInteger(i) && i >= 0 && i < parent.length,
      "E_INDEX", "Invalid array element");
    parent.splice(i, 1);
  } else {
    delete parent[key];
  }
  return safeClone(result);
}
export function mergeObjects(left, right, depth = 0) {
  assert(depth <= LIMITS.maxDepth, "E_DEPTH", "Merge too deep");
  if (!isPlain(left) || !isPlain(right)) return safeClone(right);
  const result = safeClone(left);
  for (const [key, value] of Object.entries(right)) {
    assert(!["__proto__", "prototype", "constructor"].includes(key),
      "E_FIELD", "Unsafe merge field");
    result[key] = Object.hasOwn(result, key) && isPlain(result[key]) &&
      isPlain(value) ? mergeObjects(result[key], value, depth + 1) :
      safeClone(value);
  }
  return safeClone(result);
}
export function boundedOutput(value) {
  const result = safeClone(value);
  assert(Buffer.byteLength(JSON.stringify(result)) <= LIMITS.maxOutputBytes,
    "E_OUTPUT", "Output exceeds byte budget");
  return result;
}
