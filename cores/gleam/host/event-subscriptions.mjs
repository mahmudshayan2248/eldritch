// Durable deterministic behavior consumer. Dispatch and acknowledgement are
// separate commits: a crash between them replays idempotent task planning.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readIdentity, readJournal, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { schedule, tasks } from "./behavior-runtime.mjs";

const file = dir => join(dir, "event-subscriptions.json");
const REPLAY_ACK = "REPLAY_BEHAVIOR_DEAD_LETTER";
const MAX_RECOVERY_ATTEMPTS = 2;
const LEASE_MS = 30_000;
const UUID = /^[0-9a-f-]{36}$/;

// A dead-letter's original 3 dispatch attempts and provenance are immutable.
// Optional recovery metadata is backwards-compatible with existing ledgers.
function validateRecovery(recovery) {
  if (recovery === undefined) return;
  if (!recovery || !Number.isSafeInteger(recovery.attempts) ||
      recovery.attempts < 1 || recovery.attempts > MAX_RECOVERY_ATTEMPTS ||
      !["claimed", "failed", "recovered", "exhausted"].includes(recovery.status) ||
      !Number.isSafeInteger(recovery.updatedAt) || recovery.updatedAt < 0 ||
      !Number.isSafeInteger(recovery.readyAt) || recovery.readyAt < 0 ||
      !Number.isSafeInteger(recovery.expiresAt) || recovery.expiresAt < 0) {
    throw Error("Invalid subscription recovery evidence");
  }
  if (recovery.status === "claimed") {
    if (typeof recovery.token !== "string" || !UUID.test(recovery.token) ||
        recovery.expiresAt !== recovery.updatedAt + LEASE_MS ||
        recovery.readyAt !== 0) throw Error("Invalid subscription recovery lease");
  } else if (recovery.token !== null || recovery.expiresAt !== 0 ||
      (recovery.status === "failed" &&
       (recovery.attempts >= MAX_RECOVERY_ATTEMPTS ||
        recovery.readyAt !== recovery.updatedAt + 1000)) ||
      (recovery.status !== "failed" && recovery.readyAt !== 0) ||
      (recovery.status === "exhausted" &&
       recovery.attempts !== MAX_RECOVERY_ATTEMPTS)) {
    throw Error("Invalid subscription recovery completion");
  }
}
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
    validateRecovery(dead.recovery);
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


// Operator-only, replay-safe recovery. This never resets the live journal
// offset or silently requeues a poison event. A fresh 30s lease fences
// competing operators. If the process dies after planning tasks but before
// the acknowledgement, the next explicit replay after lease expiration
// uses the same event and task idempotency keys.
export function replaySubscriptionDeadLetter(
  dir, sequence, acknowledgement, now = Date.now(),
) {
  time(now);
  if (acknowledgement !== REPLAY_ACK) {
    throw Error("Explicit " + REPLAY_ACK + " acknowledgement required");
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw Error("Invalid subscription dead-letter sequence");
  }
  const claim = withExclusive(dir, () => {
    assertRunning(dir, "replay-subscription-dead-letter");
    const state = load(dir);
    const letter = state.deadLetters.find(dead => dead.sequence === sequence);
    if (!letter) throw Error("Unknown subscription dead letter");
    const previous = letter.recovery;
    if (previous?.status === "recovered") {
      return { sequence, alreadyRecovered: true, attempts: previous.attempts };
    }
    if (previous?.status === "exhausted") {
      return { sequence, exhausted: true, manualReviewRequired: true };
    }
    if (previous?.status === "claimed" && previous.expiresAt > now ||
        previous?.status === "failed" && previous.readyAt > now) {
      return { sequence, skipped: "backpressure", attempts: previous.attempts };
    }
    if ((previous?.attempts ?? 0) >= MAX_RECOVERY_ATTEMPTS) {
      // The second attempt may have committed a task before the worker
      // was killed. Do not silently issue a third attempt.
      if (previous.status === "claimed") {
        letter.recovery = { status: "exhausted", attempts: previous.attempts,
          token: null, updatedAt: now, readyAt: 0, expiresAt: 0 };
        save(dir, state);
      }
      return { sequence, exhausted: true, manualReviewRequired: true };
    }
    const attempts = (previous?.attempts ?? 0) + 1;
    if (attempts > MAX_RECOVERY_ATTEMPTS) {
      throw Error("Subscription recovery attempts exhausted");
    }
    const token = randomUUID();
    letter.recovery = {
      status: "claimed", attempts, token,
      updatedAt: now, readyAt: 0, expiresAt: now + LEASE_MS,
    };
    save(dir, state);
    return { sequence, token, attempts };
  });
  if (!claim.token) return claim;

  let error = null;
  try {
    scheduleWithContentionRetry(dir, sequence);
    // Idempotent task admission is still subject to the normal approval
    // gate. A no-op due to removed/nonmatching rules is not "recovered".
    if (!tasks(dir).some(task => task.eventSeq === sequence)) {
      throw Error("No behavior task exists for replayed event");
    }
  } catch (caught) { error = caught; }

  return withExclusive(dir, () => {
    assertRunning(dir, "acknowledge-subscription-replay");
    const state = load(dir);
    const letter = state.deadLetters.find(dead => dead.sequence === sequence);
    if (letter?.recovery?.token !== claim.token) {
      throw Error("Stale subscription dead-letter recovery receipt");
    }
    letter.recovery = error ?
      { status: claim.attempts === MAX_RECOVERY_ATTEMPTS ? "exhausted" : "failed",
        attempts: claim.attempts, token: null, updatedAt: now,
        readyAt: claim.attempts === MAX_RECOVERY_ATTEMPTS ? 0 : now + 1000,
        expiresAt: 0 } :
      { status: "recovered", attempts: claim.attempts, token: null,
        updatedAt: now, readyAt: 0, expiresAt: 0 };
    save(dir, state);
    return {
      sequence, recovered: !error, failed: Boolean(error),
      exhausted: Boolean(error) && claim.attempts === MAX_RECOVERY_ATTEMPTS,
      attempts: claim.attempts,
      // No source messages, untrusted rule data or exception strings in
      // the operator-visible result or persistent recovery metadata.
    };
  });
}
