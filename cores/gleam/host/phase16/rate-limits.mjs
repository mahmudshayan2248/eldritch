// Pure bounded rate limiting models: no timers, caches or background tasks.
import { assert, boundedArray, digest, identifier,
  integer, object, safeClone } from "./primitives.mjs";
export function normalizeBucket(raw) {
  object(raw);
  const capacity = integer(raw.capacity, 1, 1_000_000);
  const tokens = integer(raw.tokens ?? capacity, 0, capacity);
  const refill = integer(raw.refill, 1, 1_000_000);
  const periodMs = integer(raw.periodMs, 1000, 86_400_000);
  const updatedAt = integer(raw.updatedAt ?? 0, 0,
    Number.MAX_SAFE_INTEGER);
  return { capacity, tokens, refill, periodMs, updatedAt };
}
export function refillBucket(raw, now) {
  const bucket = normalizeBucket(raw);
  const at = integer(now, bucket.updatedAt, Number.MAX_SAFE_INTEGER);
  const elapsed = at - bucket.updatedAt;
  const periods = Math.floor(elapsed / bucket.periodMs);
  if (!periods) return { bucket, replenished: 0 };
  const addition = Math.min(bucket.capacity - bucket.tokens,
    periods * bucket.refill);
  bucket.tokens += addition;
  bucket.updatedAt += periods * bucket.periodMs;
  return { bucket, replenished: addition };
}
export function spendTokens(raw, cost, now) {
  const amount = integer(cost, 1, 1_000_000);
  const { bucket } = refillBucket(raw, now);
  const permitted = amount <= bucket.tokens;
  if (permitted) bucket.tokens -= amount;
  const deficit = permitted ? 0 : amount - bucket.tokens;
  const periodsNeeded = deficit ?
    Math.ceil(deficit / bucket.refill) : 0;
  return {
    permitted,
    bucket,
    remaining: bucket.tokens,
    retryAfterMs: permitted ? 0 :
      bucket.updatedAt + periodsNeeded * bucket.periodMs - now,
  };
}
export function previewTokenSpend(raw, cost, now) {
  const result = spendTokens(raw, cost, now);
  return { permitted: result.permitted,
    wouldRemain: result.remaining,
    retryAfterMs: result.retryAfterMs,
    readOnly: true, executed: false };
}
export function normalizeWindow(raw) {
  object(raw);
  const limit = integer(raw.limit, 1, 1_000_000);
  const intervalMs = integer(raw.intervalMs, 1000, 86_400_000);
  const events = boundedArray(raw.events ?? [], 8192)
    .map(value => integer(value, 0, Number.MAX_SAFE_INTEGER))
    .sort((a, b) => a - b);
  return { limit, intervalMs, events };
}
export function rollingWindowCount(raw, now) {
  const bucket = normalizeWindow(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const retained = bucket.events.filter(t => t > at - bucket.intervalMs &&
    t <= at);
  const expired = bucket.events.length - retained.length;
  return { count: retained.length, expired,
    remaining: Math.max(0, bucket.limit - retained.length),
    oldestRetained: retained[0] ?? null, retained };
}
export function admitRollingWindow(raw, now) {
  const bucket = normalizeWindow(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const count = rollingWindowCount(bucket, at);
  if (count.count >= bucket.limit) {
    return {
      permitted: false, bucket,
      retryAfterMs: count.retained[0] + bucket.intervalMs - at,
    };
  }
  const next = {
    limit: bucket.limit,
    intervalMs: bucket.intervalMs,
    events: [...count.retained, at],
  };
  return { permitted: true, bucket: normalizeWindow(next),
    retryAfterMs: 0 };
}
export function leakyQueue(raw, now, incoming = 0) {
  object(raw);
  const intervalMs = integer(raw.intervalMs, 1, 86_400_000);
  const rate = integer(raw.rate, 1, 1_000_000);
  const capacity = integer(raw.capacity, 1, 1_000_000);
  const queue = integer(raw.queue ?? 0, 0, capacity);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const last = integer(raw.updatedAt ?? 0, 0, at);
  const amount = integer(incoming, 0, 1_000_000);
  const elapsed = Math.floor((at - last) / intervalMs);
  const drained = Math.min(queue, elapsed * rate);
  const waiting = queue - drained;
  const accepted = Math.min(amount, capacity - waiting);
  const rejected = amount - accepted;
  return { accepted, rejected, drained,
    state: { intervalMs, rate, capacity,
      queue: waiting + accepted,
      updatedAt: last + elapsed * intervalMs } };
}
export function normalizeQuotas(raw) {
  object(raw);
  const quotas = {};
  for (const [name, settings] of Object.entries(raw)) {
    identifier(name);
    quotas[name] = normalizeBucket(settings);
  }
  assert(Object.keys(quotas).length <= 64, "E_QUOTA_CAP",
    "Too many rate limit domains");
  return Object.fromEntries(Object.entries(quotas).sort(([a], [b]) =>
    a.localeCompare(b)));
}
export function checkQuotas(raw, spending, now) {
  const quotas = normalizeQuotas(raw);
  object(spending);
  const proposals = [];
  const denied = [];
  const next = safeClone(quotas);
  for (const [key, amount] of Object.entries(spending)) {
    identifier(key);
    assert(Object.hasOwn(next, key), "E_QUOTA_UNKNOWN",
      "Quota domain does not exist");
    const decision = spendTokens(next[key], amount, now);
    proposals.push({ domain: key, tokens: amount,
      permitted: decision.permitted,
      retryAfterMs: decision.retryAfterMs });
    if (!decision.permitted) denied.push(key);
    next[key] = decision.bucket;
  }
  return { approved: denied.length === 0,
    denied, proposals,
    before: quotas,
    after: denied.length ? quotas : next,
    atomic: true };
}
export function quotaScenarios(raw, scenarios, now) {
  const base = normalizeQuotas(raw);
  const rows = boundedArray(scenarios, 128);
  return rows.map((scenario, index) => ({
    index, ...checkQuotas(base, scenario, now),
  }));
}
export function quotaHealth(raw) {
  const quotas = normalizeQuotas(raw);
  const status = Object.entries(quotas).map(([name, bucket]) => ({
    name, tokens: bucket.tokens,
    capacity: bucket.capacity,
    ratio: bucket.tokens / bucket.capacity,
    exhausted: bucket.tokens === 0,
  }));
  return { quotas: status, exhausted: status.filter(q =>
    q.exhausted).map(q => q.name),
    fingerprint: digest(quotas) };
}
export function retryDelay(policy, attempt, seed = 1) {
  object(policy);
  const n = integer(attempt, 1, 16);
  const base = integer(policy.baseMs ?? 1000, 1, 60_000);
  const cap = integer(policy.capMs ?? 300_000, base, 86_400_000);
  const mode = policy.mode ?? "exponential";
  assert(["constant", "linear", "exponential"].includes(mode),
    "E_RETRY_MODE", "Unsupported retry mode");
  const unbounded = mode === "constant" ? base :
    mode === "linear" ? base * n : base * 2 ** (n - 1);
  const delay = Math.min(cap, unbounded);
  if (policy.jitter !== true) return delay;
  const random = integer(seed, 1, 2147483646);
  const value = random * 16807 % 2147483647;
  return Math.floor(delay / 2 + value / 2147483647 * delay / 2);
}
export function retrySchedule(policy, attempts, startAt) {
  const limit = integer(attempts, 1, 16);
  let current = integer(startAt, 0, Number.MAX_SAFE_INTEGER);
  const schedule = [];
  for (let attempt = 1; attempt <= limit; attempt++) {
    const waitMs = retryDelay(policy, attempt, attempt * 31);
    current += waitMs;
    schedule.push({ attempt, waitMs, at: current });
  }
  return schedule;
}
