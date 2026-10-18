// Pure bounded retry-queue model; never claims real coordinator leases.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone,
} from "./primitives.mjs";
const STATUS = new Set(["pending", "leased", "done", "dead", "cancelled"]);
export function normalizeQueue(raw) {
  object(raw, "queue");
  assert(raw.schema === 1, "E_QUEUE_SCHEMA", "Unsupported queue schema");
  const settings = {
    maxAttempts: integer(raw.settings?.maxAttempts ?? 3, 1, 16),
    baseRetryMs: integer(raw.settings?.baseRetryMs ?? 1000, 1, 60_000),
    maxBackoffMs: integer(raw.settings?.maxBackoffMs ?? 300_000,
      1000, 86_400_000),
    leaseMs: integer(raw.settings?.leaseMs ?? 60_000, 1000, 3_600_000),
  };
  const items = boundedArray(raw.items ?? [], 1024, "queue items").map(item => {
    object(item);
    const id = identifier(item.id);
    const state = item.state ?? "pending";
    assert(STATUS.has(state), "E_QUEUE_STATE", "Invalid state");
    const attempts = integer(item.attempts ?? 0, 0, settings.maxAttempts);
    const availableAt = integer(item.availableAt ?? 0, 0,
      Number.MAX_SAFE_INTEGER);
    const lease = item.lease === null || item.lease === undefined ?
      null : safeClone(object(item.lease));
    if (state === "leased") {
      assert(lease && typeof lease.owner === "string" &&
        Number.isSafeInteger(lease.expiresAt) &&
        lease.expiresAt >= 0 &&
        Number.isSafeInteger(lease.fence) && lease.fence > 0,
      "E_QUEUE_LEASE", "Invalid live lease");
    } else assert(lease === null, "E_QUEUE_LEASE",
      "Inactive item retains a lease");
    return { id, state, attempts, availableAt, lease,
      payload: safeClone(item.payload ?? null),
      fence: integer(item.fence ?? 0, 0, 1024),
      result: safeClone(item.result ?? null),
      failure: item.failure ?? null,
      priority: integer(item.priority ?? 0, -100, 100),
    };
  });
  const ids = new Set();
  for (const item of items) {
    assert(!ids.has(item.id), "E_QUEUE_DUP", "Duplicate queue id");
    ids.add(item.id);
    assert(item.state !== "leased" || item.lease.fence === item.fence,
      "E_QUEUE_FENCE", "Lease fence not current");
  }
  return { schema: 1, settings,
    items: items.sort((a, b) => a.id.localeCompare(b.id)) };
}
export function emptyQueue(options = {}) {
  return normalizeQueue({ schema: 1, settings: options, items: [] });
}
export function enqueue(raw, incoming) {
  const queue = normalizeQueue(raw);
  object(incoming);
  const id = identifier(incoming.id);
  const duplicate = queue.items.find(row => row.id === id);
  if (duplicate) {
    assert(digest(duplicate.payload) ===
      digest(incoming.payload ?? null), "E_QUEUE_CONFLICT",
      "Idempotency key conflicts with prior payload");
    return { queue, added: false, duplicate: true };
  }
  assert(queue.items.length < 1024, "E_QUEUE_CAPACITY",
    "Queue capacity exhausted");
  queue.items.push({
    id, state: "pending", attempts: 0,
    availableAt: integer(incoming.availableAt ?? 0, 0,
      Number.MAX_SAFE_INTEGER),
    lease: null, payload: safeClone(incoming.payload ?? null),
    fence: 0, result: null, failure: null,
    priority: integer(incoming.priority ?? 0, -100, 100),
  });
  return { queue: normalizeQueue(queue), added: true, duplicate: false };
}
export function claim(raw, workerId, now) {
  const queue = normalizeQueue(raw);
  const owner = identifier(workerId);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const existing = queue.items.find(item => item.state === "leased" &&
    item.lease.owner === owner && item.lease.expiresAt > at);
  if (existing) return { queue, claimed: existing,
    reused: true, changed: false };
  const candidates = queue.items.filter(item =>
    item.state === "pending" && item.availableAt <= at)
    .sort((a, b) => b.priority - a.priority ||
      a.availableAt - b.availableAt || a.id.localeCompare(b.id));
  if (!candidates.length) {
    return { queue, claimed: null, reused: false, changed: false };
  }
  const selected = candidates[0];
  selected.state = "leased";
  selected.attempts++;
  selected.fence++;
  selected.lease = { owner, expiresAt: at + queue.settings.leaseMs,
    fence: selected.fence };
  return { queue: normalizeQueue(queue),
    claimed: safeClone(selected), reused: false, changed: true };
}
export function renew(raw, id, workerId, fence, now) {
  const queue = normalizeQueue(raw);
  const item = queue.items.find(row => row.id === identifier(id));
  assert(item !== undefined && item.state === "leased",
    "E_QUEUE_STALE", "Task is not leased");
  assert(item.lease.owner === identifier(workerId) &&
    item.fence === integer(fence, 1, 1024), "E_QUEUE_STALE",
    "Worker fence mismatch");
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  assert(item.lease.expiresAt > at, "E_QUEUE_STALE", "Lease expired");
  item.lease.expiresAt = at + queue.settings.leaseMs;
  return { queue: normalizeQueue(queue),
    expiresAt: item.lease.expiresAt, renewed: true };
}
export function complete(raw, id, workerId, fence, result, now) {
  const queue = normalizeQueue(raw);
  const item = queue.items.find(row => row.id === identifier(id));
  assert(item !== undefined, "E_QUEUE_TASK", "Unknown queue item");
  const safe = safeClone(result);
  if (item.state === "done") {
    assert(item.fence === fence && digest(item.result) === digest(safe),
      "E_QUEUE_STALE", "Completion does not match committed receipt");
    return { queue, completed: false, duplicate: true };
  }
  assert(item.state === "leased" && item.lease.owner === workerId &&
    item.fence === fence && item.lease.expiresAt > now,
    "E_QUEUE_STALE", "Lease no longer active");
  item.state = "done";
  item.result = safe;
  item.lease = null;
  return { queue: normalizeQueue(queue), completed: true, duplicate: false };
}
export function exponentialBackoff(settings, attempt) {
  const n = integer(attempt, 1, 16);
  const base = integer(settings.baseRetryMs, 1, 60_000);
  const max = integer(settings.maxBackoffMs, 1000, 86_400_000);
  return Math.min(max, base * 2 ** (n - 1));
}
export function failTask(raw, id, workerId, fence, reason, now) {
  const queue = normalizeQueue(raw);
  const item = queue.items.find(row => row.id === identifier(id));
  assert(item?.state === "leased" && item.lease.owner === workerId &&
    item.fence === fence && item.lease.expiresAt > now,
    "E_QUEUE_STALE", "Cannot fail inactive lease");
  const timestamp = integer(now, 0, Number.MAX_SAFE_INTEGER);
  item.failure = String(reason).slice(0, 256);
  item.lease = null;
  if (item.attempts >= queue.settings.maxAttempts) {
    item.state = "dead";
  } else {
    item.state = "pending";
    item.availableAt = timestamp +
      exponentialBackoff(queue.settings, item.attempts);
  }
  return { queue: normalizeQueue(queue),
    retried: item.state === "pending", dead: item.state === "dead" };
}
export function expireLeases(raw, now, limit = 8) {
  const queue = normalizeQueue(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const size = integer(limit, 1, 64);
  const expired = queue.items.filter(item => item.state === "leased" &&
    item.lease.expiresAt <= at).sort((a, b) =>
    a.lease.expiresAt - b.lease.expiresAt ||
    a.id.localeCompare(b.id)).slice(0, size);
  for (const item of expired) {
    item.failure = "lease expired";
    item.lease = null;
    if (item.attempts >= queue.settings.maxAttempts) item.state = "dead";
    else {
      item.state = "pending";
      item.availableAt = at +
        exponentialBackoff(queue.settings, item.attempts);
    }
  }
  return { queue: normalizeQueue(queue),
    released: expired.map(item => item.id),
    fenced: expired.length };
}
export function cancel(raw, id) {
  const queue = normalizeQueue(raw);
  const item = queue.items.find(row => row.id === identifier(id));
  assert(item !== undefined, "E_QUEUE_TASK", "Task missing");
  assert(["pending", "dead"].includes(item.state), "E_QUEUE_ACTIVE",
    "Cannot cancel an active lease or committed result");
  item.state = "cancelled";
  return { queue: normalizeQueue(queue), cancelled: true };
}
export function queueSummary(raw, now = 0) {
  const queue = normalizeQueue(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const counts = Object.fromEntries([...STATUS].map(state => [state, 0]));
  let expired = 0;
  let ready = 0;
  let delayed = 0;
  for (const item of queue.items) {
    counts[item.state]++;
    if (item.state === "leased" && item.lease.expiresAt <= at) expired++;
    if (item.state === "pending" && item.availableAt <= at) ready++;
    if (item.state === "pending" && item.availableAt > at) delayed++;
  }
  return { counts, ready, delayed, expired,
    total: queue.items.length, fingerprint: digest(queue),
    singleWriterRequired: true };
}
export function queuePreview(raw, now) {
  const queue = normalizeQueue(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const available = queue.items.filter(row =>
    row.state === "pending" && row.availableAt <= at)
    .sort((a, b) => b.priority - a.priority ||
      a.id.localeCompare(b.id));
  return { next: available[0]?.id ?? null,
    eligible: available.map(item => item.id),
    readOnly: true, changed: false };
}
export function replayQueue(events, options = {}) {
  let state = emptyQueue(options);
  const trace = [];
  for (const event of boundedArray(events, 128)) {
    object(event);
    let result;
    if (event.type === "enqueue") {
      result = enqueue(state, event.task);
    } else if (event.type === "claim") {
      result = claim(state, event.workerId, event.now);
    } else if (event.type === "finish") {
      result = complete(state, event.id, event.workerId,
        event.fence, event.result, event.now);
    } else if (event.type === "expire") {
      result = expireLeases(state, event.now, event.limit ?? 8);
    } else if (event.type === "cancel") {
      result = cancel(state, event.id);
    } else {
      throw Error("Unknown queue simulation event");
    }
    state = result.queue;
    trace.push({ type: event.type, hash: digest(state) });
  }
  return { queue: state, trace };
}
