// Safe, versioned, content-addressed message envelope negotiation and validation.
import { assert, boundedArray, digest, identifier, integer,
  object, safeClone, text } from "./primitives.mjs";

const PROTOCOL = "eldritch.offline/v1";
const ROLES = new Set(["coordinator", "worker", "operator", "observer"]);
const TYPES = new Set([
  "hello", "capabilities", "task-proposal", "task-claim",
  "task-result", "lease-renewal", "lease-revocation",
  "health-report", "policy-review", "receipt-status",
  "error-report", "goodbye",
]);
export function normalizeHeader(raw) {
  object(raw, "message header");
  assert(raw.protocol === PROTOCOL, "E_ENVELOPE_VERSION",
    "Unsupported envelope protocol");
  assert(ROLES.has(raw.senderRole), "E_ENVELOPE_ROLE",
    "Invalid sender role");
  identifier(raw.sender, "sender");
  identifier(raw.recipient, "recipient");
  identifier(raw.messageId, "message id");
  assert(TYPES.has(raw.type), "E_ENVELOPE_TYPE",
    "Unknown message kind");
  const issuedAt = integer(raw.issuedAt, 0, Number.MAX_SAFE_INTEGER);
  const expiresAt = integer(raw.expiresAt, issuedAt,
    Number.MAX_SAFE_INTEGER);
  const sequence = integer(raw.sequence, 0,
    Number.MAX_SAFE_INTEGER);
  const correlationId = raw.correlationId === null || raw.correlationId ===
    undefined ? null : identifier(raw.correlationId);
  return {
    protocol: PROTOCOL,
    sender: raw.sender, recipient: raw.recipient,
    senderRole: raw.senderRole, type: raw.type,
    messageId: raw.messageId,
    correlationId, issuedAt, expiresAt, sequence,
  };
}
export function constructEnvelope(header, payload) {
  const normalized = normalizeHeader(header);
  const body = safeClone(payload);
  const payloadHash = digest(body);
  const document = {
    header: normalized,
    payload: body,
    payloadHash,
  };
  return { ...document, envelopeHash: digest(document) };
}
export function verifyEnvelope(input, now) {
  object(input, "envelope");
  const header = normalizeHeader(input.header);
  const payload = safeClone(input.payload);
  assert(input.payloadHash === digest(payload),
    "E_ENVELOPE_PAYLOAD", "Payload digest mismatch");
  assert(input.envelopeHash === digest({
    header, payload, payloadHash: input.payloadHash,
  }), "E_ENVELOPE_HASH", "Envelope checksum mismatch");
  const current = integer(now, 0, Number.MAX_SAFE_INTEGER);
  assert(current >= header.issuedAt, "E_ENVELOPE_EARLY",
    "Envelope was issued in the future");
  assert(current <= header.expiresAt, "E_ENVELOPE_EXPIRED",
    "Envelope is expired");
  return { header, payload, payloadHash: input.payloadHash,
    envelopeHash: input.envelopeHash };
}
export function envelopeIdentity(envelope) {
  object(envelope);
  const header = normalizeHeader(envelope.header);
  return {
    sender: header.sender,
    recipient: header.recipient,
    messageId: header.messageId,
    sequence: header.sequence,
    hash: envelope.envelopeHash,
  };
}
export function normalizeCapabilities(raw) {
  object(raw, "capability negotiation");
  assert(raw.protocol === PROTOCOL, "E_CAP_VERSION",
    "Capability protocol mismatch");
  const types = boundedArray(raw.types ?? [], 32)
    .map(type => text(type, 128));
  assert(types.every(type => TYPES.has(type)), "E_CAP_TYPE",
    "Unknown advertised message type");
  const features = boundedArray(raw.features ?? [], 128)
    .map(feature => identifier(feature));
  const maxPayloadBytes = integer(raw.maxPayloadBytes ?? 65536,
    1024, 262144);
  const maxInflight = integer(raw.maxInflight ?? 1, 1, 128);
  return { protocol: PROTOCOL, types: [...new Set(types)].sort(),
    features: [...new Set(features)].sort(),
    maxPayloadBytes, maxInflight };
}
export function negotiateCapabilities(local, remote) {
  const a = normalizeCapabilities(local);
  const b = normalizeCapabilities(remote);
  return {
    protocol: PROTOCOL,
    types: a.types.filter(type => b.types.includes(type)),
    features: a.features.filter(feature => b.features.includes(feature)),
    maxPayloadBytes: Math.min(a.maxPayloadBytes, b.maxPayloadBytes),
    maxInflight: Math.min(a.maxInflight, b.maxInflight),
    compatible: a.types.some(type => b.types.includes(type)),
  };
}
export function validateMessageType(envelope, negotiated) {
  const offer = normalizeCapabilities(negotiated);
  const kind = normalizeHeader(envelope.header).type;
  assert(offer.types.includes(kind), "E_CAP_MISMATCH",
    "Message type not negotiated");
  assert(Buffer.byteLength(JSON.stringify(envelope.payload)) <=
    offer.maxPayloadBytes, "E_CAP_SIZE", "Payload exceeds negotiated budget");
  return true;
}
export function replayGuard() {
  return { schema: 1, peers: {}, seen: [] };
}
export function normalizeReplayGuard(raw) {
  object(raw, "replay guard");
  assert(raw.schema === 1, "E_REPLAY_SCHEMA", "Unknown replay guard");
  const peers = safeClone(object(raw.peers));
  const seen = boundedArray(raw.seen, 1024)
    .map(row => safeClone(object(row)));
  return { schema: 1, peers, seen };
}
export function guardEnvelope(rawGuard, envelope, now) {
  const guard = normalizeReplayGuard(rawGuard);
  const verified = verifyEnvelope(envelope, now);
  const { sender, messageId, sequence } = verified.header;
  const prior = guard.seen.find(item => item.sender === sender &&
    item.messageId === messageId);
  if (prior) {
    assert(prior.hash === verified.envelopeHash, "E_REPLAY_CONFLICT",
      "Reused message id has different content");
    return { admitted: false, duplicate: true,
      guard, receipt: prior };
  }
  const lastSequence = guard.peers[sender] ?? -1;
  assert(sequence > lastSequence, "E_REPLAY_SEQUENCE",
    "Sequence is not monotonic");
  assert(guard.seen.length < 1024, "E_REPLAY_CAPACITY",
    "Replay guard is full");
  const receipt = {
    sender, messageId, sequence, hash: verified.envelopeHash,
    admittedAt: now,
  };
  const next = { schema: 1,
    peers: { ...guard.peers, [sender]: sequence },
    seen: [...guard.seen, receipt] };
  return { admitted: true, duplicate: false,
    guard: next, receipt };
}
export function reduceReplayGuard(rawGuard, before, acknowledgement) {
  assert(acknowledgement === "PRUNE_VERIFIED_REPLAY_HISTORY",
    "E_REPLAY_APPROVAL", "Explicit replay pruning approval required");
  const guard = normalizeReplayGuard(rawGuard);
  const timestamp = integer(before, 0, Number.MAX_SAFE_INTEGER);
  const kept = guard.seen.filter(item => item.admittedAt >= timestamp);
  return {
    guard: { ...guard, seen: kept },
    removed: guard.seen.length - kept.length,
    sequencesRetained: true,
  };
}
export function batchVerifyEnvelopes(envelopes, now, guard = replayGuard()) {
  let state = normalizeReplayGuard(guard);
  const admitted = [];
  const duplicates = [];
  for (const item of boundedArray(envelopes, 512)) {
    const result = guardEnvelope(state, item, now);
    state = result.guard;
    if (result.admitted) admitted.push(result.receipt);
    else duplicates.push(result.receipt);
  }
  return { guard: state, admitted, duplicates };
}
export function envelopeSummary(envelopes) {
  const rows = boundedArray(envelopes, 1024);
  const counts = {};
  const senders = new Set();
  let earliest = Infinity;
  let latest = 0;
  for (const row of rows) {
    const header = normalizeHeader(row.header);
    counts[header.type] = (counts[header.type] ?? 0) + 1;
    senders.add(header.sender);
    earliest = Math.min(earliest, header.issuedAt);
    latest = Math.max(latest, header.issuedAt);
  }
  return { count: rows.length, kinds: counts,
    peers: [...senders].sort(),
    earliest: rows.length ? earliest : null,
    latest: rows.length ? latest : null };
}
export function describeProtocol() {
  return {
    id: PROTOCOL,
    roles: [...ROLES].sort(),
    types: [...TYPES].sort(),
    integrity: "SHA-256 checksum; NOT authentication or signature",
    transport: "not implemented; offline envelope validation only",
    multiCoordinatorSafe: false,
  };
}
