// Pure resource admission and reservation projection. No worker execution.
import {
  LIMITS, assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";

export function normalizeCapacity(raw) {
  object(raw, "resource capacity");
  const result = {};
  const keys = Object.keys(raw);
  assert(keys.length <= 64, "E_CAPACITY", "Too many resources");
  for (const key of keys) {
    identifier(key, "resource name");
    result[key] = integer(raw[key], 0, 1_000_000_000, key);
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) =>
    a.localeCompare(b)));
}
export function normalizeDemand(raw, capacity) {
  object(raw, "resource demand");
  const normalized = normalizeCapacity(raw);
  for (const key of Object.keys(normalized)) {
    assert(Object.hasOwn(capacity, key), "E_RESOURCE_UNKNOWN",
      "Demand for unregistered resource " + key);
  }
  return normalized;
}
export function normalizeReservation(raw, capacity) {
  object(raw, "reservation");
  const id = identifier(raw.id, "reservation id");
  const demand = normalizeDemand(raw.demand, capacity);
  const priority = integer(raw.priority ?? 0, -100, 100,
    "reservation priority");
  const expiresAt = raw.expiresAt === null || raw.expiresAt === undefined ?
    null : integer(raw.expiresAt, 0, Number.MAX_SAFE_INTEGER);
  const labels = boundedArray(raw.labels ?? [], 24).map(item =>
    identifier(item, "reservation label"));
  return { id, demand, priority, expiresAt, labels };
}
export function normalizeLedger(raw) {
  object(raw, "resource ledger");
  const capacity = normalizeCapacity(raw.capacity);
  const reservations = boundedArray(raw.reservations ?? [], 256,
    "reservations").map(row => normalizeReservation(row, capacity));
  const ids = new Set();
  for (const item of reservations) {
    assert(!ids.has(item.id), "E_RESERVATION_DUP",
      "Duplicate resource reservation");
    ids.add(item.id);
  }
  const used = Object.fromEntries(Object.keys(capacity).map(k => [k, 0]));
  for (const item of reservations) {
    for (const [key, amount] of Object.entries(item.demand)) {
      used[key] += amount;
      assert(used[key] <= capacity[key], "E_CAPACITY_EXCEEDED",
        "Reservations exceed available resources");
    }
  }
  return { capacity, reservations: reservations.sort((a, b) =>
    a.id.localeCompare(b.id)) };
}
export function resourceUsage(raw) {
  const ledger = normalizeLedger(raw);
  const used = Object.fromEntries(Object.keys(ledger.capacity)
    .map(k => [k, 0]));
  for (const reservation of ledger.reservations) {
    for (const [key, amount] of Object.entries(reservation.demand)) {
      used[key] += amount;
    }
  }
  const available = Object.fromEntries(Object.entries(ledger.capacity)
    .map(([key, capacity]) => [key, capacity - used[key]]));
  const saturation = Object.fromEntries(Object.entries(ledger.capacity)
    .map(([key, capacity]) => [key, capacity === 0 ?
      (used[key] ? 1 : 0) : used[key] / capacity]));
  return { used, available, capacity: ledger.capacity,
    saturation, reservations: ledger.reservations.length,
    fingerprint: digest(ledger) };
}
export function canReserve(raw, demand) {
  const ledger = normalizeLedger(raw);
  const normalized = normalizeDemand(demand, ledger.capacity);
  const usage = resourceUsage(ledger);
  const shortages = [];
  for (const [resource, needed] of Object.entries(normalized)) {
    if (needed > usage.available[resource]) {
      shortages.push({ resource, needed, available: usage.available[resource],
        shortfall: needed - usage.available[resource] });
    }
  }
  return { admitted: shortages.length === 0,
    shortages, available: usage.available };
}
export function reserve(raw, reservation) {
  const ledger = normalizeLedger(raw);
  const item = normalizeReservation(reservation, ledger.capacity);
  assert(!ledger.reservations.some(r => r.id === item.id),
    "E_RESERVATION_DUP", "Reservation already exists");
  const admission = canReserve(ledger, item.demand);
  if (!admission.admitted) return {
    admitted: false, shortages: admission.shortages, ledger,
  };
  ledger.reservations.push(item);
  return { admitted: true, shortages: [],
    ledger: normalizeLedger(ledger) };
}
export function release(raw, id) {
  const ledger = normalizeLedger(raw);
  const key = identifier(id);
  const matches = ledger.reservations.filter(item => item.id === key);
  if (!matches.length) return { released: false, ledger };
  const next = ledger.reservations.filter(item => item.id !== key);
  return { released: true,
    ledger: normalizeLedger({ capacity: ledger.capacity,
      reservations: next }) };
}
export function reapExpired(raw, now) {
  const ledger = normalizeLedger(raw);
  integer(now, 0, Number.MAX_SAFE_INTEGER, "clock");
  const removed = ledger.reservations.filter(r =>
    r.expiresAt !== null && r.expiresAt <= now).map(r => r.id);
  const remaining = ledger.reservations.filter(r => !removed.includes(r.id));
  return { expired: removed, released: removed.length,
    ledger: normalizeLedger({
      capacity: ledger.capacity, reservations: remaining,
    }) };
}
export function batchAdmit(raw, requests, options = {}) {
  let ledger = normalizeLedger(raw);
  boundedArray(requests, LIMITS.maxSteps, "requests");
  object(options, "options");
  const policy = options.policy ?? "best-effort";
  assert(["best-effort", "all-or-nothing"].includes(policy), "E_BATCH",
    "Unsupported admission policy");
  const sorted = requests.map(row =>
    normalizeReservation(row, ledger.capacity))
    .sort((a, b) => b.priority - a.priority ||
      a.id.localeCompare(b.id));
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const item of sorted) {
    assert(!seen.has(item.id), "E_RESERVATION_DUP",
      "Duplicate batch reservation");
    seen.add(item.id);
    const result = reserve(ledger, item);
    if (result.admitted) {
      ledger = result.ledger;
      accepted.push(item.id);
    } else {
      rejected.push({ id: item.id, shortages: result.shortages });
    }
  }
  if (policy === "all-or-nothing" && rejected.length) {
    return { committed: false, accepted: [], rejected,
      ledger: normalizeLedger(raw) };
  }
  return { committed: accepted.length > 0, accepted, rejected, ledger };
}
export function dominantResourceShare(raw, demand) {
  const ledger = normalizeLedger(raw);
  const normalized = normalizeDemand(demand, ledger.capacity);
  let largest = { resource: null, share: 0 };
  for (const [resource, amount] of Object.entries(normalized)) {
    const total = ledger.capacity[resource];
    if (total === 0 && amount > 0) return {
      resource, share: Infinity, impossible: true,
    };
    const share = total === 0 ? 0 : amount / total;
    if (share > largest.share) largest = { resource, share };
  }
  return { ...largest, impossible: false };
}
export function fairAllocate(raw, requests) {
  const ledger = normalizeLedger(raw);
  const pool = boundedArray(requests, LIMITS.maxSteps).map(item =>
    normalizeReservation(item, ledger.capacity));
  const ranked = pool.map(item => ({
    ...item,
    dominantShare: dominantResourceShare(ledger, item.demand).share,
  })).sort((a, b) => a.dominantShare - b.dominantShare ||
    b.priority - a.priority || a.id.localeCompare(b.id));
  return batchAdmit(ledger, ranked);
}
export function capacityScenario(raw, changes) {
  const ledger = normalizeLedger(raw);
  const next = { ...ledger.capacity };
  for (const [key, value] of Object.entries(normalizeCapacity(changes))) {
    assert(Object.hasOwn(next, key), "E_RESOURCE_UNKNOWN",
      "Unknown capacity target");
    next[key] = value;
  }
  const newCapacity = normalizeCapacity(next);
  const usage = resourceUsage(ledger);
  const violations = Object.keys(newCapacity).filter(k =>
    usage.used[k] > newCapacity[k]).map(resource => ({
      resource, used: usage.used[resource],
      nextCapacity: newCapacity[resource],
    }));
  return { feasible: violations.length === 0, violations,
    proposedCapacity: newCapacity, readOnly: true };
}
