// Deterministic policy evaluation for owner-approved offline capabilities.
import {
  LIMITS, assert, boundedArray, deepEqual, finite, getAt, identifier,
  object, safeClone, text,
} from "./primitives.mjs";

const OPS = new Set([
  "eq", "ne", "gt", "gte", "lt", "lte", "in", "not-in", "exists",
  "missing", "contains", "starts-with", "ends-with", "matches",
  "between", "length-gte", "length-lte", "includes-all", "includes-any",
  "type-is",
]);

export function validatePredicate(predicate, depth = 0) {
  object(predicate, "predicate");
  assert(depth <= 16, "E_POLICY_DEPTH", "Policy nesting too deep");
  const keys = Object.keys(predicate);
  if (Object.hasOwn(predicate, "all")) {
    assert(keys.length === 1, "E_POLICY", "All predicate has extra fields");
    boundedArray(predicate.all, 32, "all clauses");
    return { all: predicate.all.map(p => validatePredicate(p, depth + 1)) };
  }
  if (Object.hasOwn(predicate, "any")) {
    assert(keys.length === 1, "E_POLICY", "Any predicate has extra fields");
    boundedArray(predicate.any, 32, "any clauses");
    return { any: predicate.any.map(p => validatePredicate(p, depth + 1)) };
  }
  if (Object.hasOwn(predicate, "not")) {
    assert(keys.length === 1, "E_POLICY", "Not predicate has extra fields");
    return { not: validatePredicate(predicate.not, depth + 1) };
  }
  text(predicate.path, 512, "predicate path");
  assert(OPS.has(predicate.op), "E_POLICY_OP",
    "Unsupported policy comparator");
  assert(keys.every(k => ["path", "op", "value", "options"].includes(k)),
    "E_POLICY_FIELD", "Unknown predicate field");
  const options = predicate.options === undefined ? {} :
    safeClone(object(predicate.options, "policy options"));
  if (predicate.op === "matches") {
    assert(typeof predicate.value === "string" &&
      predicate.value.length <= 256 && !/(\+\+|\*\*|\{\d+,\}\+|\(\?)/.test(predicate.value),
    "E_REGEX", "Unsafe or unbounded regex pattern");
  }
  return { path: predicate.path, op: predicate.op,
    value: Object.hasOwn(predicate, "value") ?
      safeClone(predicate.value) : null, options };
}
function asLength(value) {
  return typeof value === "string" || Array.isArray(value) ?
    value.length : null;
}
function contained(value, needle) {
  return Array.isArray(value) ?
    value.some(item => deepEqual(item, needle)) :
    typeof value === "string" && typeof needle === "string" ?
      value.includes(needle) : false;
}
function compareNumbers(left, right, op) {
  if (typeof left !== "number" || typeof right !== "number" ||
      !Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (op === "gt") return left > right;
  if (op === "gte") return left >= right;
  if (op === "lt") return left < right;
  if (op === "lte") return left <= right;
  return false;
}
export function evaluatePredicate(raw, document, depth = 0) {
  assert(depth <= 16, "E_POLICY_DEPTH", "Policy nesting too deep");
  const predicate = validatePredicate(raw, depth);
  if (predicate.all) return predicate.all.every(item =>
    evaluatePredicate(item, document, depth + 1));
  if (predicate.any) return predicate.any.some(item =>
    evaluatePredicate(item, document, depth + 1));
  if (predicate.not) return !evaluatePredicate(predicate.not, document, depth + 1);
  const actual = getAt(document, predicate.path);
  const expected = predicate.value;
  const op = predicate.op;
  if (op === "exists") return actual !== undefined;
  if (op === "missing") return actual === undefined;
  if (actual === undefined) return false;
  if (op === "eq") return deepEqual(actual, expected);
  if (op === "ne") return !deepEqual(actual, expected);
  if (["gt", "gte", "lt", "lte"].includes(op)) {
    return compareNumbers(actual, expected, op);
  }
  if (op === "in" || op === "not-in") {
    const membership = Array.isArray(expected) &&
      expected.some(item => deepEqual(item, actual));
    return op === "in" ? membership : !membership;
  }
  if (op === "contains") return contained(actual, expected);
  if (op === "starts-with") return typeof actual === "string" &&
    typeof expected === "string" && actual.startsWith(expected);
  if (op === "ends-with") return typeof actual === "string" &&
    typeof expected === "string" && actual.endsWith(expected);
  if (op === "matches") {
    return typeof actual === "string" && actual.length <= 4096 &&
      new RegExp(expected, "u").test(actual);
  }
  if (op === "between") return typeof actual === "number" &&
    Array.isArray(expected) && expected.length === 2 &&
    Number.isFinite(expected[0]) && Number.isFinite(expected[1]) &&
    actual >= expected[0] && actual <= expected[1];
  if (op === "length-gte") return asLength(actual) !== null &&
    Number.isInteger(expected) && asLength(actual) >= expected;
  if (op === "length-lte") return asLength(actual) !== null &&
    Number.isInteger(expected) && asLength(actual) <= expected;
  if (op === "includes-all") return Array.isArray(expected) &&
    expected.every(item => contained(actual, item));
  if (op === "includes-any") return Array.isArray(expected) &&
    expected.some(item => contained(actual, item));
  if (op === "type-is") {
    return expected === "array" ? Array.isArray(actual) :
      expected === "null" ? actual === null :
      expected === "object" ? actual !== null &&
        typeof actual === "object" && !Array.isArray(actual) :
        typeof actual === expected;
  }
  throw Error("Unknown predicate comparator");
}
export function validatePolicySet(raw) {
  object(raw, "policy set");
  boundedArray(raw.rules, 128, "rules");
  const ids = new Set();
  const rules = raw.rules.map(rule => {
    object(rule, "rule");
    const id = identifier(rule.id);
    assert(!ids.has(id), "E_POLICY_DUP", "Duplicate rule id");
    ids.add(id);
    assert(["allow", "deny", "review"].includes(rule.effect),
      "E_POLICY_EFFECT", "Unsupported policy effect");
    const priority = rule.priority ?? 0;
    assert(Number.isSafeInteger(priority) &&
      priority >= -100 && priority <= 100, "E_POLICY_PRIORITY",
    "Invalid priority");
    return { id, effect: rule.effect, priority,
      when: validatePredicate(rule.when), reason: text(rule.reason ?? "", 512) };
  }).sort((a, b) => b.priority - a.priority ||
    a.id.localeCompare(b.id));
  return { defaultEffect: raw.defaultEffect === "allow" ?
    "allow" : "deny", rules };
}
export function decide(policySet, subject) {
  const set = validatePolicySet(policySet);
  const document = safeClone(subject);
  const matched = set.rules.filter(rule =>
    evaluatePredicate(rule.when, document));
  if (!matched.length) return { effect: set.defaultEffect,
    defaulted: true, matched: [], reason: "default" };
  const top = matched[0].priority;
  const atTop = matched.filter(rule => rule.priority === top);
  // Deny-overrides priority ties; "review" outranks "allow".
  const effect = atTop.some(rule => rule.effect === "deny") ? "deny" :
    atTop.some(rule => rule.effect === "review") ? "review" : "allow";
  return { effect, defaulted: false,
    matched: atTop.map(rule => rule.id),
    reason: atTop.map(rule => rule.reason).filter(Boolean).join("; ") };
}
export function filterByPolicy(documents, policySet) {
  boundedArray(documents, LIMITS.maxRecords, "documents");
  const results = [];
  const rejected = [];
  const reviews = [];
  for (let i = 0; i < documents.length; i++) {
    const document = safeClone(documents[i]);
    const decision = decide(policySet, document);
    if (decision.effect === "allow") results.push({ index: i, document });
    else if (decision.effect === "review") reviews.push({ index: i, decision });
    else rejected.push({ index: i, decision });
  }
  return { accepted: results, denied: rejected, review: reviews };
}
