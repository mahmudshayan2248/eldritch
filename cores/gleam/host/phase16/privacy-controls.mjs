// Bounded information-flow lattice and deterministic redaction previews.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";
const LEVELS = Object.freeze([
  "public", "internal", "confidential", "restricted",
]);
const INDEX = new Map(LEVELS.map((level, rank) => [level, rank]));
export function normalizeClassification(raw) {
  object(raw);
  const level = raw.level ?? "internal";
  assert(INDEX.has(level), "E_PRIVACY_LEVEL",
    "Unsupported data classification");
  const compartments = boundedArray(raw.compartments ?? [], 64)
    .map(identifier);
  const reasons = boundedArray(raw.reasons ?? [], 32)
    .map(value => text(value, 256));
  return { level, compartments: [...new Set(compartments)].sort(),
    reasons };
}
export function mayFlow(source, destination) {
  const from = normalizeClassification(source);
  const to = normalizeClassification(destination);
  const sufficient = INDEX.get(to.level) >= INDEX.get(from.level);
  const compartments = from.compartments.every(compartment =>
    to.compartments.includes(compartment));
  return { allowed: sufficient && compartments,
    levelAllowed: sufficient,
    compartmentAllowed: compartments,
    reason: !sufficient ? "destination-classification-too-low" :
      !compartments ? "missing-security-compartment" : "permitted" };
}
export function joinClassification(first, second) {
  const a = normalizeClassification(first);
  const b = normalizeClassification(second);
  const level = LEVELS[Math.max(INDEX.get(a.level), INDEX.get(b.level))];
  const compartments = [...new Set([...a.compartments,
    ...b.compartments])].sort();
  return { level, compartments,
    reasons: [...new Set([...a.reasons, ...b.reasons])] };
}
export function meetClassification(first, second) {
  const a = normalizeClassification(first);
  const b = normalizeClassification(second);
  const level = LEVELS[Math.min(INDEX.get(a.level), INDEX.get(b.level))];
  const compartments = a.compartments.filter(compartment =>
    b.compartments.includes(compartment));
  return { level, compartments, reasons: [] };
}
export function classifyFields(record, policies) {
  const document = safeClone(object(record));
  const rules = safeClone(object(policies));
  const classifications = {};
  for (const key of Object.keys(document)) {
    const value = Object.hasOwn(rules, key) ?
      rules[key] : { level: "internal" };
    classifications[key] = normalizeClassification(value);
  }
  return classifications;
}
export function redactFields(record, policies, clearance,
  acknowledgement = null) {
  const document = safeClone(object(record));
  const labels = classifyFields(document, policies);
  const viewer = normalizeClassification(clearance);
  const result = {};
  const redacted = [];
  for (const [key, value] of Object.entries(document)) {
    const decision = mayFlow(labels[key], viewer);
    if (!decision.allowed) {
      result[key] = "[REDACTED]";
      redacted.push({ key, reason: decision.reason });
    } else result[key] = value;
  }
  return {
    previewOnly: true, released: false,
    redacted, record: result,
    clearance: viewer.level,
    requiresExportApproval: true,
    acknowledgementValid: acknowledgement ===
      "REVIEW_DATA_DISCLOSURE",
  };
}
export function privacyThreatScan(document) {
  const value = safeClone(document);
  const textValue = JSON.stringify(value);
  const findings = [];
  const patterns = [
    ["private-key-marker", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u],
    ["bearer-header", /Bearer [A-Za-z0-9._-]{24,}/u],
    ["secret-field", /"(?:password|secret|api_?key|access_?token)"\s*:/iu],
    ["email-address", /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/u],
    ["phone-pattern", /\+\d{1,3}[\s-]?\d{7,13}/u],
  ];
  for (const [code, pattern] of patterns) {
    if (pattern.test(textValue)) findings.push({
      code, confidence: "heuristic",
    });
  }
  return {
    findings,
    flagged: findings.length > 0,
    automaticOutboundRelease: false,
    inspectionOnly: true,
    fingerprint: digest(value),
  };
}
export function normalizeDisclosure(raw) {
  object(raw);
  const id = identifier(raw.id);
  const classification = normalizeClassification(raw.classification);
  const recipient = identifier(raw.recipient);
  const purpose = text(raw.purpose, 512);
  const requestedAt = integer(raw.requestedAt, 0,
    Number.MAX_SAFE_INTEGER);
  const approved = raw.approved === true;
  const approvedAt = raw.approvedAt == null ? null :
    integer(raw.approvedAt, requestedAt, Number.MAX_SAFE_INTEGER);
  assert(!approved || approvedAt !== null,
    "E_DISCLOSURE_APPROVAL", "Approved request requires approval timestamp");
  return { id, classification, recipient, purpose,
    requestedAt, approved, approvedAt };
}
export function auditDisclosures(raw) {
  const rows = boundedArray(raw, 256).map(normalizeDisclosure);
  const ids = new Set();
  const unapproved = [];
  const approved = [];
  for (const row of rows) {
    assert(!ids.has(row.id), "E_DISCLOSURE_DUP",
      "Repeated disclosure request");
    ids.add(row.id);
    if (!row.approved) unapproved.push(row.id);
    else approved.push(row.id);
  }
  return { total: rows.length, approved, unapproved,
    valid: true, doesNotTransmit: true, digest: digest(rows) };
}
export function disclosureDecision(request, classification) {
  const entry = normalizeDisclosure(request);
  const requirement = normalizeClassification(classification);
  const classAllowed = mayFlow(requirement, entry.classification);
  return {
    allowedToConsider: classAllowed.allowed,
    approved: entry.approved,
    dispatchAllowed: false,
    manualDeliveryRequired: true,
    reasons: [
      ...(classAllowed.allowed ? [] : [classAllowed.reason]),
      ...(entry.approved ? [] : ["approval-missing"]),
    ],
  };
}
export function classifyAggregate(values) {
  const labels = boundedArray(values, 128)
    .map(normalizeClassification);
  return labels.reduce((current, item) =>
    joinClassification(current, item),
    { level: "public", compartments: [], reasons: [] });
}
export function verifyMonotonicFlow(path) {
  const labels = boundedArray(path, 128)
    .map(normalizeClassification);
  const violations = [];
  for (let i = 1; i < labels.length; i++) {
    const result = mayFlow(labels[i - 1], labels[i]);
    if (!result.allowed) violations.push({
      from: i - 1, to: i, reason: result.reason });
  }
  return { valid: violations.length === 0,
    violations, pathLength: labels.length };
}
export function privacySummary(raw) {
  const labels = boundedArray(raw, 256)
    .map(normalizeClassification);
  const counts = Object.fromEntries(LEVELS.map(level =>
    [level, labels.filter(row => row.level === level).length]));
  return {
    counts, strictest: labels.length ?
      LEVELS[Math.max(...labels.map(row => INDEX.get(row.level)))] : null,
    compartments: [...new Set(labels.flatMap(item =>
      item.compartments))].sort(),
    fingerprint: digest(labels),
  };
}
