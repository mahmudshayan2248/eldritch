// Pure event sourcing simulation with verifiable sequence, identity, and hash chain.
// This never replaces ELDRITCH's authoritative durable mesh journal.
import { assert, boundedArray, digest, identifier, integer,
  object, safeClone, text } from "./primitives.mjs";
const ZERO = "0".repeat(64);
const KINDS = new Set([
  "task-created", "task-ready", "task-claimed", "task-finished",
  "task-failed", "task-cancelled", "worker-online", "worker-offline",
  "signal-observed", "metric-sampled", "policy-decided", "review-opened",
  "review-approved", "review-denied", "checkpoint-recorded",
]);

export function emptyLog(stream) {
  return { schema: 1, stream: identifier(stream), head: ZERO, events: [] };
}
export function validateEvent(raw, expected, previous) {
  object(raw, "event");
  assert(raw.sequence === expected, "E_EVENT_SEQUENCE",
    "Event sequence does not match");
  assert(raw.previous === previous, "E_EVENT_CHAIN",
    "Event predecessor mismatch");
  identifier(raw.id, "event id");
  assert(KINDS.has(raw.kind), "E_EVENT_KIND", "Unsupported event kind");
  integer(raw.at, 0, Number.MAX_SAFE_INTEGER, "event clock");
  const body = {
    sequence: raw.sequence,
    id: raw.id,
    kind: raw.kind,
    at: raw.at,
    previous: raw.previous,
    payload: safeClone(raw.payload),
    metadata: safeClone(raw.metadata ?? {}),
  };
  assert(raw.hash === digest(body), "E_EVENT_HASH",
    "Event checksum mismatch");
  return { ...body, hash: raw.hash };
}
export function normalizeLog(raw) {
  object(raw, "event log");
  assert(raw.schema === 1, "E_EVENT_SCHEMA",
    "Unsupported log schema");
  const stream = identifier(raw.stream);
  const events = boundedArray(raw.events, 2048, "event entries");
  const ids = new Set();
  let previous = ZERO;
  let at = -1;
  const verified = [];
  for (let i = 0; i < events.length; i++) {
    const entry = validateEvent(events[i], i + 1, previous);
    assert(entry.at >= at, "E_EVENT_CLOCK",
      "Event time moved backwards");
    assert(!ids.has(entry.id), "E_EVENT_ID", "Duplicate event id");
    ids.add(entry.id);
    previous = entry.hash;
    at = entry.at;
    verified.push(entry);
  }
  assert(raw.head === previous, "E_EVENT_HEAD",
    "Log head does not match chain");
  return { schema: 1, stream, head: previous, events: verified };
}
export function appendEvent(raw, input) {
  const log = normalizeLog(raw);
  object(input);
  assert(log.events.length < 2048, "E_EVENT_CAPACITY",
    "Log capacity reached");
  const id = identifier(input.id);
  const duplicate = log.events.find(row => row.id === id);
  if (duplicate) {
    const same = duplicate.kind === input.kind &&
      digest(duplicate.payload) === digest(input.payload);
    assert(same, "E_EVENT_CONFLICT", "Event id reused for different payload");
    return { log, appended: false, duplicate: true,
      event: duplicate };
  }
  const at = integer(input.at, 0, Number.MAX_SAFE_INTEGER);
  const last = log.events.at(-1);
  assert(!last || at >= last.at, "E_EVENT_CLOCK",
    "Event clock not monotonic");
  assert(KINDS.has(input.kind), "E_EVENT_KIND", "Unknown event kind");
  const body = {
    sequence: log.events.length + 1,
    id, kind: input.kind, at, previous: log.head,
    payload: safeClone(input.payload ?? null),
    metadata: safeClone(input.metadata ?? {}),
  };
  const event = { ...body, hash: digest(body) };
  const next = { ...log, head: event.hash,
    events: [...log.events, event] };
  return { log: normalizeLog(next), event,
    appended: true, duplicate: false };
}
export function appendBatch(raw, inputs) {
  let state = normalizeLog(raw);
  const accepted = [];
  const duplicates = [];
  for (const input of boundedArray(inputs, 512, "event batch")) {
    const result = appendEvent(state, input);
    state = result.log;
    if (result.appended) accepted.push(result.event.id);
    if (result.duplicate) duplicates.push(result.event.id);
  }
  return { log: state, accepted, duplicates };
}
export function readEvents(raw, from = 1, limit = 100) {
  const log = normalizeLog(raw);
  integer(from, 1, 2049, "from sequence");
  integer(limit, 1, 2048, "event page");
  return {
    stream: log.stream,
    head: log.head,
    entries: log.events.slice(from - 1, from - 1 + limit),
    next: from - 1 + limit < log.events.length ?
      from + limit : null,
  };
}
export function eventAt(raw, sequence) {
  const log = normalizeLog(raw);
  integer(sequence, 1, 2048);
  return log.events[sequence - 1] ?? null;
}
export function filterEvents(raw, options = {}) {
  const log = normalizeLog(raw);
  object(options);
  const kinds = options.kinds === undefined ? null :
    boundedArray(options.kinds, 32).map(value => text(value, 128));
  const since = options.since ?? 0;
  const until = options.until ?? Number.MAX_SAFE_INTEGER;
  integer(since, 0, Number.MAX_SAFE_INTEGER);
  integer(until, since, Number.MAX_SAFE_INTEGER);
  return log.events.filter(entry =>
    entry.at >= since && entry.at <= until &&
    (kinds === null || kinds.includes(entry.kind)));
}
export function logStatistics(raw) {
  const log = normalizeLog(raw);
  const kinds = new Map();
  const timeBuckets = new Map();
  for (const event of log.events) {
    kinds.set(event.kind, (kinds.get(event.kind) ?? 0) + 1);
    const bucket = Math.floor(event.at / 3_600_000) * 3_600_000;
    timeBuckets.set(bucket, (timeBuckets.get(bucket) ?? 0) + 1);
  }
  return {
    stream: log.stream,
    count: log.events.length,
    firstAt: log.events[0]?.at ?? null,
    lastAt: log.events.at(-1)?.at ?? null,
    counts: Object.fromEntries([...kinds].sort(([a], [b]) =>
      a.localeCompare(b))),
    hourlyBuckets: [...timeBuckets].sort(([a], [b]) => a - b)
      .map(([hour, count]) => ({ hour, count })),
    head: log.head,
  };
}
export function compareLogs(first, second) {
  const a = normalizeLog(first);
  const b = normalizeLog(second);
  assert(a.stream === b.stream, "E_EVENT_STREAM",
    "Cannot compare unrelated event streams");
  const limit = Math.min(a.events.length, b.events.length);
  let common = 0;
  while (common < limit &&
    a.events[common].hash === b.events[common].hash) common++;
  return {
    common, identical: a.head === b.head,
    divergenceAt: common < limit ? common + 1 : null,
    onlyFirst: a.events.slice(common).map(row => row.id),
    onlySecond: b.events.slice(common).map(row => row.id),
    firstHead: a.head, secondHead: b.head,
  };
}
export function verifyPrefix(full, prefix) {
  const a = normalizeLog(full);
  const b = normalizeLog(prefix);
  assert(a.stream === b.stream, "E_EVENT_STREAM",
    "Different event stream");
  if (b.events.length > a.events.length) return false;
  return b.events.every((item, i) => item.hash === a.events[i].hash);
}
export function forkLog(raw, sequence, newStream) {
  const source = normalizeLog(raw);
  integer(sequence, 0, source.events.length);
  const truncated = source.events.slice(0, sequence);
  const lineage = { from: source.stream,
    atSequence: sequence, ancestorHead: truncated.at(-1)?.hash ?? ZERO };
  return {
    source: lineage,
    log: { schema: 1,
      stream: identifier(newStream),
      head: ZERO, events: [] },
  };
}
export function verifyEventProof(log, sequence, expectedHash) {
  const result = eventAt(log, sequence);
  return result !== null && result.hash === expectedHash;
}
export function compactEventIndex(log) {
  const normalized = normalizeLog(log);
  const byKind = {};
  for (const entry of normalized.events) {
    if (!byKind[entry.kind]) byKind[entry.kind] = [];
    byKind[entry.kind].push(entry.sequence);
  }
  return { stream: normalized.stream, head: normalized.head,
    byKind, count: normalized.events.length };
}
export function queryIndex(log, index, kind) {
  const normalized = normalizeLog(log);
  object(index);
  assert(index.head === normalized.head && index.stream === normalized.stream,
    "E_EVENT_INDEX", "Stale event index rejected");
  assert(index.count === normalized.events.length, "E_EVENT_INDEX",
    "Index count mismatch");
  return (index.byKind[text(kind, 128)] ?? []).map(seq =>
    normalized.events[seq - 1]);
}
export function replayTasks(log) {
  const normalized = normalizeLog(log);
  const tasks = new Map();
  const warnings = [];
  for (const entry of normalized.events) {
    const payload = entry.payload;
    if (!payload || typeof payload !== "object" ||
      typeof payload.taskId !== "string") continue;
    const key = payload.taskId;
    if (entry.kind === "task-created") {
      if (tasks.has(key)) {
        warnings.push({ id: entry.id, issue: "duplicate-task" });
        continue;
      }
      tasks.set(key, { id: key, status: "pending", attempts: 0,
        createdAt: entry.at, updatedAt: entry.at });
      continue;
    }
    if (!tasks.has(key)) {
      warnings.push({ id: entry.id, issue: "unknown-task" });
      continue;
    }
    const task = tasks.get(key);
    const transitions = {
      "task-ready": ["pending", "blocked"],
      "task-claimed": ["ready"],
      "task-finished": ["leased"],
      "task-failed": ["leased"],
      "task-cancelled": ["pending", "ready", "blocked"],
    };
    const states = {
      "task-ready": "ready",
      "task-claimed": "leased",
      "task-finished": "done",
      "task-failed": "dead",
      "task-cancelled": "cancelled",
    };
    const permitted = transitions[entry.kind];
    if (!permitted) continue;
    if (!permitted.includes(task.status)) {
      warnings.push({ id: entry.id, issue: "invalid-transition" });
      continue;
    }
    if (entry.kind === "task-claimed") task.attempts++;
    task.status = states[entry.kind];
    task.updatedAt = entry.at;
  }
  return { tasks: [...tasks.values()].sort((a, b) =>
    a.id.localeCompare(b.id)), warnings };
}
