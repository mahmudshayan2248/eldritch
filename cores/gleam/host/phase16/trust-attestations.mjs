// Offline attestation evidence and bounded trust checks.
// SHA256 is integrity evidence, not a digital signature or authorization.
import {
  assert, boundedArray, deepEqual, digest,
  identifier, integer, object, safeClone, text,
} from "./primitives.mjs";

export function normalizeClaim(raw) {
  object(raw, "attestation claim");
  const subject = identifier(raw.subject);
  const predicate = identifier(raw.predicate);
  const issuedAt = integer(raw.issuedAt, 0, Number.MAX_SAFE_INTEGER);
  const expiresAt = integer(raw.expiresAt, issuedAt,
    Number.MAX_SAFE_INTEGER);
  const issuer = identifier(raw.issuer);
  const evidence = boundedArray(raw.evidence ?? [], 32)
    .map(item => text(item, 512));
  const value = safeClone(raw.value);
  const context = safeClone(object(raw.context ?? {}));
  return {
    subject, predicate, issuer, issuedAt,
    expiresAt, evidence, value, context,
  };
}
export function createAttestation(raw, id) {
  const claim = normalizeClaim(raw);
  const key = identifier(id);
  const statement = { schema: 1, id: key, claim };
  return {
    ...statement,
    checksum: digest(statement),
    authenticated: false,
    signature: null,
  };
}
export function verifyAttestation(raw, now) {
  object(raw, "attestation");
  assert(raw.schema === 1, "E_ATTEST_SCHEMA",
    "Unsupported evidence format");
  const id = identifier(raw.id);
  const claim = normalizeClaim(raw.claim);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  assert(raw.checksum === digest({ schema: 1, id, claim }),
    "E_ATTEST_DIGEST", "Attestation evidence checksum mismatch");
  return {
    validDigest: true,
    active: claim.issuedAt <= at && at <= claim.expiresAt,
    expired: at > claim.expiresAt,
    future: at < claim.issuedAt,
    authenticated: false,
    trustedIssuer: false,
    signatureVerified: false,
    payload: claim,
  };
}
export function normalizeEvidenceBundle(raw) {
  const entries = boundedArray(raw, 256).map(entry => {
    const envelope = object(entry);
    const id = identifier(envelope.id);
    const claim = normalizeClaim(envelope.claim);
    const checksum = text(envelope.checksum, 128);
    assert(checksum === digest({ schema: 1, id, claim }),
      "E_ATTEST_DIGEST", "Bundled evidence checksum mismatch");
    return { schema: 1, id, claim, checksum };
  });
  const ids = new Set();
  for (const entry of entries) {
    assert(!ids.has(entry.id), "E_ATTEST_DUP",
      "Duplicate evidence id");
    ids.add(entry.id);
  }
  return entries.sort((a, b) => a.id.localeCompare(b.id));
}
export function evidenceBundleStatus(raw, now) {
  const entries = normalizeEvidenceBundle(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const expired = [], active = [], future = [];
  for (const entry of entries) {
    const result = verifyAttestation(entry, at);
    if (result.active) active.push(entry.id);
    else if (result.expired) expired.push(entry.id);
    else future.push(entry.id);
  }
  return {
    count: entries.length, active, expired, future,
    fingerprint: digest(entries),
    selfSigned: false,
    authenticSignatures: 0,
    cryptographicIdentityEstablished: false,
  };
}
export function claimsFor(raw, subject, predicate = null) {
  const bundle = normalizeEvidenceBundle(raw);
  const key = identifier(subject);
  const relation = predicate === null ? null : identifier(predicate);
  return bundle.filter(entry => entry.claim.subject === key &&
    (relation === null || entry.claim.predicate === relation));
}
export function conflictingClaims(raw) {
  const items = normalizeEvidenceBundle(raw);
  const groups = new Map();
  for (const item of items) {
    const key = item.claim.subject + ":" + item.claim.predicate;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const disagreements = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const incompatible = group.some(item =>
      !deepEqual(item.claim.value, group[0].claim.value));
    if (incompatible) {
      disagreements.push({
        key, attestationIds: group.map(item => item.id),
        unresolved: true, notAutomaticallyArbitrated: true,
      });
    }
  }
  return disagreements;
}
export function sourceCoverage(raw) {
  const bundle = normalizeEvidenceBundle(raw);
  const byIssuer = new Map();
  for (const item of bundle) {
    if (!byIssuer.has(item.claim.issuer)) {
      byIssuer.set(item.claim.issuer, new Set());
    }
    byIssuer.get(item.claim.issuer).add(item.claim.subject);
  }
  return [...byIssuer].sort(([a], [b]) =>
    a.localeCompare(b)).map(([issuer, subjects]) => ({
    issuer, count: subjects.size,
    subjects: [...subjects].sort(),
    independentlyVerifiedIssuer: false,
  }));
}
export function attestationFreshness(raw, now) {
  const items = normalizeEvidenceBundle(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  return items.map(item => ({
    id: item.id,
    ageMs: Math.max(0, at - item.claim.issuedAt),
    ttlMs: item.claim.expiresAt - item.claim.issuedAt,
    remainingMs: Math.max(0, item.claim.expiresAt - at),
    expired: item.claim.expiresAt < at,
    future: item.claim.issuedAt > at,
  }));
}
export function evaluateTrustPolicy(raw, config, now) {
  const bundle = normalizeEvidenceBundle(raw);
  const policy = object(config);
  const issuers = boundedArray(policy.allowedIssuers ?? [], 128)
    .map(identifier);
  const required = boundedArray(policy.requiredPredicates ?? [], 128)
    .map(identifier);
  const subjects = boundedArray(policy.subjects ?? [], 128)
    .map(identifier);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const findings = [];
  const accepted = [];
  for (const item of bundle) {
    const verification = verifyAttestation(item, at);
    if (!verification.active) {
      findings.push({ id: item.id, code: "not-current" });
      continue;
    }
    if (!issuers.includes(item.claim.issuer)) {
      findings.push({ id: item.id, code: "issuer-not-allowed" });
      continue;
    }
    if (subjects.length && !subjects.includes(item.claim.subject)) {
      findings.push({ id: item.id, code: "subject-not-allowed" });
      continue;
    }
    accepted.push(item);
  }
  for (const predicate of required) {
    if (!accepted.some(entry => entry.claim.predicate === predicate)) {
      findings.push({ id: null, code: "required-claim-missing",
        predicate });
    }
  }
  return {
    policyMatches: findings.length === 0,
    findings, allowedEvidenceIds: accepted.map(item => item.id),
    evidenceAuthenticityVerified: false,
    authorizationGranted: false,
    deploymentPermitted: false,
  };
}
export function attestationChange(before, after) {
  const a = normalizeEvidenceBundle(before);
  const b = normalizeEvidenceBundle(after);
  const old = new Map(a.map(item => [item.id, item]));
  const next = new Map(b.map(item => [item.id, item]));
  return {
    added: [...next.keys()].filter(id => !old.has(id)).sort(),
    removed: [...old.keys()].filter(id => !next.has(id)).sort(),
    altered: [...next].filter(([id, item]) =>
      old.has(id) && old.get(id).checksum !== item.checksum)
      .map(([id]) => id),
    unchanged: digest(a) === digest(b),
    persisted: false,
  };
}
export function attestationPreview(raw, now) {
  const items = normalizeEvidenceBundle(raw);
  const status = evidenceBundleStatus(items, now);
  return {
    ...status,
    conflicts: conflictingClaims(items),
    sourceCoverage: sourceCoverage(items),
    reviewRequired: true,
    independentVerificationNotPerformed: true,
    usableAsAuthorization: false,
  };
}
