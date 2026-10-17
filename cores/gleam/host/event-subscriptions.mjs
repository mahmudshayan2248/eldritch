// Durable deterministic behavior consumer. Dispatch and acknowledgement are
// separate commits: a crash between them replays idempotent task planning.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readIdentity, readJournal, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { schedule } from "./behavior-runtime.mjs";

const file = dir => join(dir, "event-subscriptions.json");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fingerprint = (events, offset) => hash(events.slice(0, offset));
const time = now => {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - 30000)
    throw Error("Invalid dispatch time");
};

function load(dir) {
  const identity = readIdentity(dir);
  if (!existsSync(file(dir))) {
    if (identity.subscriptionsRequired) throw Error("Required subscriptions missing");
    return { schema: 1, identity: identity.id, consumer: "behavior", offset: 0,
      fingerprint: fingerprint([], 0), pending: null, deadLetters: [] };
  }
  const state = readJsonFile(file(dir), "Event subscriptions");
  const journal = readJournal(dir);
  if (!state || state.schema !== 1 || state.identity !== identity.id || state.consumer !== "behavior" ||
      !Number.isSafeInteger(state.offset) || state.offset < 0 || state.offset > journal.length ||
      state.fingerprint !== fingerprint(journal, state.offset) ||
      !Array.isArray(state.deadLetters) || state.deadLetters.length > 64) throw Error("Subscription integrity mismatch");
  for (const dead of state.deadLetters) {
    if (!Number.isSafeInteger(dead.sequence) || dead.sequence < 1 || dead.sequence > state.offset ||
        dead.eventHash !== hash(journal[dead.sequence - 1]) || dead.attempts !== 3 ||
        !["handler-rejected", "dispatch-interrupted"].includes(dead.reason)) throw Error("Invalid subscription dead letter");
  }
  const p = state.pending;
  if (p !== null && (!p || p.sequence !== state.offset + 1 || !journal[p.sequence - 1] ||
      p.eventHash !== hash(journal[p.sequence - 1]) || !Number.isSafeInteger(p.attempts) ||
      p.attempts < 1 || p.attempts > 3 || !Number.isSafeInteger(p.readyAt) || p.readyAt < 0 ||
      !Number.isSafeInteger(p.expiresAt) || p.expiresAt < 0 ||
      (p.token !== null && (typeof p.token !== "string" || !/^[a-f0-9-]{36}$/.test(p.token))))) {
    throw Error("Invalid subscription pending delivery");
  }
  return state;
}

function save(dir, state) {
  writeAtomicJSON(file(dir), state);
  const identity = readIdentity(dir);
  if (!identity.subscriptionsRequired) writeAtomicJSON(join(dir, "identity.json"),
    { ...identity, subscriptionsRequired: true });
}

function advance(dir, state) {
  state.offset = state.pending.sequence;
  state.fingerprint = fingerprint(readJournal(dir), state.offset);
  state.pending = null;
}

function deadLetter(dir, state, reason) {
  if (state.deadLetters.length >= 64) throw Error("Subscription dead-letter capacity reached");
  const { sequence, eventHash, attempts } = state.pending;
  state.deadLetters.push({ sequence, eventHash, attempts, reason });
  advance(dir, state);
}

export function subscriptionStatus(dir) {
  const state = load(dir);
  return { consumer: state.consumer, offset: state.offset,
    backlog: readJournal(dir).length - state.offset,
    pending: state.pending ? { sequence: state.pending.sequence, attempts: state.pending.attempts,
      readyAt: state.pending.readyAt, expiresAt: state.pending.expiresAt } : null,
    deadLetters: state.deadLetters, deadLetterCapacity: 64 };
}

// After claiming a dispatch token, normal competing consumers may briefly
// hold the single-host file lock while this process schedules a task. Such
// contention is not a handler failure; retry only the exact lock-busy error.
// The retry budget is finite and never relaxes the lock or interlock gates.
function scheduleWithContentionRetry(dir, sequence) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 8; attempt++) {
    try { return schedule(dir, sequence); }
    catch (error) {
      if (error?.message !== "Another ELDRITCH process currently holds the lock" ||
          attempt === 7) throw error;
      Atomics.wait(pause, 0, 0, 10);
    }
  }
}

export function dispatchBehaviorEvent(dir, now = Date.now()) {
  time(now);
  const claimed = withExclusive(dir, () => {
    assertRunning(dir, "dispatch-behavior-event");
    const state = load(dir);
    const event = readJournal(dir)[state.offset];
    if (!event) return { skipped: "caught-up" };
    const p = state.pending;
    if (p && (p.readyAt > now || (p.token && p.expiresAt > now))) return { skipped: "backpressure" };
    if (p?.attempts === 3) {
      deadLetter(dir, state, "dispatch-interrupted");
      save(dir, state);
      return { deadLettered: true };
    }
    state.pending = { sequence: event.seq, eventHash: hash(event), attempts: (p?.attempts ?? 0) + 1,
      readyAt: now, expiresAt: now + 30000, token: randomUUID() };
    save(dir, state);
    return { ...state.pending };
  });
  if (!claimed.token) return claimed;
  let failed = false;
  try { scheduleWithContentionRetry(dir, claimed.sequence); }
  catch { failed = true; }
  return withExclusive(dir, () => {
    assertRunning(dir, "acknowledge-behavior-event");
    const state = load(dir);
    if (state.pending?.token !== claimed.token) throw Error("Stale subscription acknowledgement");
    if (failed && claimed.attempts < 3) {
      state.pending.token = null;
      state.pending.readyAt = now + 1000 * 2 ** (claimed.attempts - 1);
    } else if (failed) deadLetter(dir, state, "handler-rejected");
    else advance(dir, state);
    save(dir, state);
    return { acknowledged: !failed, failed, deadLettered: failed && claimed.attempts === 3,
      sequence: claimed.sequence };
  });
}
