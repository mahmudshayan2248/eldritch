// Thin host runtime for compiled Gleam. No AI and no dynamic code execution.
import { mkdirSync, copyFileSync, cpSync, existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { memoryStats } from "./memory.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { createManifest } from "./backup-integrity.mjs";
import { hydrateReplay } from "./organism-checkpoint.mjs";
import * as organism from "../build/dev/javascript/eldritch_native/eldritch_native.mjs";
import * as clock from "../build/dev/javascript/eldritch_native/eldritch_native/clock.mjs";
import * as evolution from "../build/dev/javascript/eldritch_native/eldritch_native/evolution.mjs";
import {
  dataDirectory, initialize, readIdentity, readJournal,
  appendJournal, readRhythms, writeRhythms, withExclusive,
} from "./store.mjs";

const VALID_SIGNALS = new Set(["heartbeat", "discovery", "alarm", "recover", "shutdown"]);
const MAX_MAGNITUDE = 100;

function ensure(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return withExclusive(directory, () => initialize(directory));
}

export function birth(directory = dataDirectory()) {
  return ensure(directory);
}

export function replay(directory = dataDirectory()) {
  ensure(directory);
  const id = readIdentity(directory).id;
  const events = readJournal(directory);
  const { state } = hydrateReplay(directory, events);
  return { id, state, events };
}

function appendSignal(directory, events, kind, magnitude, at, key = null) {
  if (!VALID_SIGNALS.has(kind)) throw new Error("Unsupported ELDRITCH signal");
  if (!Number.isSafeInteger(magnitude) || magnitude < 0 || magnitude > MAX_MAGNITUDE) {
    throw new Error("Signal magnitude must be an integer from 0 to 100");
  }
  if (key && events.some((event) => event.key === key)) {
    return { duplicate: true, event: events.find((event) => event.key === key) };
  }
  const event = {
    seq: events.length + 1, id: randomUUID(), at, kind, magnitude, key,
  };
  appendJournal(directory, event);
  // The authoritative append succeeded under the caller's exclusive lock.
  // Reuse the already-verified journal snapshot for the state projection:
  // do not reopen and reparse the entire event history just to include
  // the event that this same operation successfully persisted.
  events.push(event);
  return { duplicate: false, event };
}

export function recordSignal(kind, magnitude = 1, options = {}) {
  const directory = options.directory || dataDirectory();
  ensure(directory);
  return withExclusive(directory, () => {
    assertRunning(directory, "record-organism-signal");
    // The host applies the typed Gleam permission policy before persistence.
    const policyName = kind === "discovery" ? "observe" : "heartbeat";
    if (!organism.permit_command(policyName, false) || !VALID_SIGNALS.has(kind)) {
      throw new Error("Event blocked by the Gleam ward");
    }
    const events = readJournal(directory);
    const result = appendSignal(
      directory, events, kind, magnitude, Date.now(), options.key || null,
    );
    return { ...result, status: project(directory, events) };
  });
}

function project(directory, verifiedEvents = null, knownRhythms = null) {
  // Only internal callers holding the write lock supply a verified
  // snapshot. Public status() always reads the journal afresh.
  const id = readIdentity(directory).id;
  const events = verifiedEvents ?? readJournal(directory);
  const { state } = hydrateReplay(directory, events);
  return {
    identity: id,
    line: organism.status_line(state),
    quarantine: organism.is_quarantined(state),
    eventCount: events.length,
    latestSequence: events.length,
    nextHeartbeat: (knownRhythms ?? readRhythms(directory)).heartbeat.nextDueMs,
  };
}

export function status(directory = dataDirectory()) {
  ensure(directory);
  return { ...project(directory), memory: memoryStats(directory) };
}

export function events(directory = dataDirectory(), limit = 50) {
  ensure(directory);
  return readJournal(directory).slice(-Math.min(200, Math.max(1, limit)));
}

export function tick(directory = dataDirectory(), now = Date.now()) {
  ensure(directory);
  return withExclusive(directory, () => {
    assertRunning(directory, "heartbeat-tick");
    const rhythms = readRhythms(directory);
    const heartbeat = rhythms.heartbeat;
    const current = clock.create("heartbeat", heartbeat.nextDueMs, heartbeat.everyMs);
    const scheduled = heartbeat.enabled && clock.due(current, now);
    let emitted = null;
    let events = null;
    let projectedRhythms = rhythms;
    if (scheduled) {
      events = readJournal(directory);
      const id = "rhythm:heartbeat:" + heartbeat.nextDueMs;
      const localState = replayState(directory, events);
      if (!organism.is_quarantined(localState)) {
        // Energy is symbolic: replenish only when needed, using replayable events.
        if (localState.energy <= 10) {
          appendSignal(directory, events, "recover", 30, now,
                       "rhythm:recover:" + heartbeat.nextDueMs);
          // appendSignal updated the in-memory verified journal only after
          // appendJournal completed. No extra history read is necessary.
        }
        emitted = appendSignal(directory, events, "heartbeat", 1, now, id);
      }
      const next = clock.advance(current, now);
      projectedRhythms = {
        ...rhythms,
        heartbeat: { ...heartbeat, nextDueMs: next.next_due_ms },
      };
      writeRhythms(directory, projectedRhythms);
    }
    return { due: scheduled, emitted,
      status: project(directory, events, projectedRhythms) };
  });
}

function replayState(directory, events) {
  return hydrateReplay(directory, events).state;
}

export function evolve(seed = 13) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 1_000_000_000) {
    throw new Error("Simulation seed is out of bounds");
  }
  const initial = evolution.seed();
  const candidate = evolution.mutate(initial, seed);
  return {
    initial: {
      observationMs: initial.observation_ms,
      anomalyThreshold: initial.anomaly_threshold,
      attentionBudget: initial.attention_budget,
    },
    candidate: {
      observationMs: candidate.observation_ms,
      anomalyThreshold: candidate.anomaly_threshold,
      attentionBudget: candidate.attention_budget,
    },
    score: evolution.fitness(candidate, 7, 3),
  };
}

export function backup(destination, directory = dataDirectory()) {
  ensure(directory);
  const target = resolve(destination);
  const source = resolve(directory);
  if (target === source || target.startsWith(source + sep)) {
    throw new Error("Backup must be outside the live data directory");
  }
  return withExclusive(directory, () => {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    let files = 0;
    for (const file of ["identity.json", "chronicle.jsonl", "chronicle-archive.json", "organism-checkpoint.json",
                        "rhythms.json", "approved-sources.json", "behavior-rules.json", "behavior-tasks.json",
                        "evolution-control.json", "mesh-state.json",
                        "intelligence-state.json", "resilience-state.json",
                        "operational-metrics.json", "event-outbox.json", "event-subscriptions.json", "memory-index.json",
                        "mesh-health-history.json"]) {
      if (existsSync(join(directory, file))) {
        copyFileSync(join(directory, file), join(target, file));
        files++;
      }
    }
    if (existsSync(join(directory, "memory"))) {
      cpSync(join(directory, "memory"), join(target, "memory"), {
        recursive: true, force: false, errorOnExist: true,
      });
    }
    const integrity = createManifest(target);
    return { destination: target, files,
      memoryIncluded: existsSync(join(directory, "memory")), integrity };
  });
}
