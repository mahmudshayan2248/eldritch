// Optional, operator-created typed organism checkpoints. Every historical
// event remains authoritative; fast replay skips only validated state
// transitions for the checkpoint prefix. This is not history deletion.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readIdentity, readJournal, readJsonFile, withExclusive,
  writeAtomicJSON } from "./store.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import * as core from "../build/dev/javascript/eldritch_native/eldritch_native.mjs";

const ACK = "CREATE_TYPED_ORGANISM_CHECKPOINT";
const MAX_BYTES = 16 * 1024;
const SHA = /^[a-f0-9]{64}$/;
const FIELDS = ["identity", "generation", "heartbeats", "energy",
  "discoveries", "alarms", "phase"];
const PHASES = new Set(["awakening", "awake", "hibernating", "quarantined"]);
const digest = value => createHash("sha256").update(value).digest("hex");
const path = dir => join(dir, "organism-checkpoint.json");

function snapshot(state) {
  return {
    identity: state.identity, generation: state.generation,
    heartbeats: state.heartbeats, energy: state.energy,
    discoveries: state.discoveries, alarms: state.alarms,
    phase: core.checkpoint_phase(state),
  };
}
function proof(state) {
  const line = core.status_line(state);
  const quarantined = core.is_quarantined(state);
  return { line, quarantined,
    stateHash: digest(JSON.stringify([state.identity, line, quarantined])) };
}
function assertStateShape(state, identity) {
  if (!state || typeof state !== "object" || Array.isArray(state) ||
      JSON.stringify(Object.keys(state)) !== JSON.stringify(FIELDS) ||
      state.identity !== identity ||
      !PHASES.has(state.phase) ||
      !["generation", "heartbeats", "energy", "discoveries", "alarms"]
        .every(key => Number.isSafeInteger(state[key]) && state[key] >= 0) ||
      state.energy > 100 || state.generation !== state.discoveries) {
    throw Error("Invalid typed organism checkpoint state");
  }
}
function hydrate(data) {
  const v = data.state;
  const typed = core.hydrate_checkpoint(
    v.identity, v.generation, v.heartbeats, v.energy,
    v.discoveries, v.alarms, v.phase,
  );
  if (!typed || !core.checkpoint_result_ok(typed)) {
    throw Error("Gleam rejected typed organism checkpoint");
  }
  const state = core.checkpoint_result_state(typed);
  if (JSON.stringify(snapshot(state)) !== JSON.stringify(v) ||
      JSON.stringify(proof(state)) !== JSON.stringify(data.proof)) {
    throw Error("Hydrated organism checkpoint proof mismatch");
  }
  return state;
}
function fullState(identity, events) {
  let state = core.birth(identity);
  for (const event of events) {
    state = core.apply_event(state, event.kind, event.magnitude);
  }
  return state;
}
function checkDocument(dir, events) {
  const file = path(dir);
  let stat;
  try { stat = lstatSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
    throw Error("Typed organism checkpoint must be a bounded regular file");
  }
  const data = readJsonFile(file, "Typed organism checkpoint");
  const identity = readIdentity(dir).id;
  if (!data || data.schema !== 1 ||
      data.stateVersion !== core.checkpoint_semantics_version() ||
      data.identity !== identity ||
      !Number.isSafeInteger(data.sequence) || data.sequence < 1 ||
      data.sequence > events.length || !SHA.test(data.eventsDigest || "") ||
      !data.proof || typeof data.proof.line !== "string" ||
      data.proof.line.length > 512 ||
      typeof data.proof.quarantined !== "boolean" ||
      !SHA.test(data.proof.stateHash || "") ||
      !SHA.test(data.digest || "")) {
    throw Error("Typed organism checkpoint schema or identity mismatch");
  }
  const { digest: sealed, ...body } = data;
  if (sealed !== digest(JSON.stringify(body))) {
    throw Error("Typed organism checkpoint integrity mismatch");
  }
  assertStateShape(data.state, identity);
  if (digest(JSON.stringify(events.slice(0, data.sequence))) !== data.eventsDigest) {
    throw Error("Typed organism checkpoint event-prefix mismatch");
  }
  return data;
}

// This helper accepts only an internally validated checkpoint from
// checkDocument(). Verification runs exactly once per inspection; read-only
// inspection must never reopen or rehash the very same checkpoint twice.
function replayValidated(identity, events, checkpoint) {
  if (!checkpoint) return {
    state: fullState(identity, events), mode: "full-replay",
    checkpointSequence: 0, replayedEvents: events.length,
  };
  let state = hydrate(checkpoint);
  for (let i = checkpoint.sequence; i < events.length; i++) {
    const event = events[i];
    state = core.apply_event(state, event.kind, event.magnitude);
  }
  return { state, mode: "typed-checkpoint",
    checkpointSequence: checkpoint.sequence,
    replayedEvents: events.length - checkpoint.sequence };
}

// The event store still validates all archived and hot records on each
// read. Only the typed Gleam transition loop is shortened.
export function hydrateReplay(dir, events = readJournal(dir), {
  fullReplay = false,
} = {}) {
  const identity = readIdentity(dir).id;
  if (fullReplay) return replayValidated(identity, events, null);
  return replayValidated(identity, events, checkDocument(dir, events));
}

export function inspectOrganismCheckpoint(dir, { verifyFullReplay = false } = {}) {
  const events = readJournal(dir);
  const checkpoint = checkDocument(dir, events);
  if (!checkpoint) {
    return { present: false, sourceHistoryRetained: true,
      fullReplayAvailable: true, readOnly: true };
  }
  const hydrated = replayValidated(checkpoint.identity, events, checkpoint);
  let fullReplayEquivalent = null;
  if (verifyFullReplay) {
    const expected = fullState(readIdentity(dir).id, events);
    fullReplayEquivalent = JSON.stringify(snapshot(expected)) ===
      JSON.stringify(snapshot(hydrated.state)) &&
      JSON.stringify(proof(expected)) === JSON.stringify(proof(hydrated.state));
    if (!fullReplayEquivalent) throw Error("Typed organism checkpoint diverged from full replay");
  }
  return {
    present: true, verified: true,
    sequence: checkpoint.sequence,
    eventCount: events.length,
    replayedEvents: hydrated.replayedEvents,
    mode: hydrated.mode, phase: core.checkpoint_phase(hydrated.state),
    checkpointDigest: checkpoint.digest,
    fullReplayEquivalent, sourceHistoryRetained: true,
    fullReplayAvailable: true, readOnly: true,
  };
}

export function createOrganismCheckpoint(dir, acknowledgement) {
  if (acknowledgement !== ACK) {
    throw Error("Explicit " + ACK + " acknowledgement required");
  }
  return withExclusive(dir, () => {
    // Unlike inspection, checkpoint creation is not allowed in emergency
    // mode. Require an explicit operator pause, not merely workAllowed=false.
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before creating typed checkpoint");
    }
    const identity = readIdentity(dir).id;
    const events = readJournal(dir);
    if (!events.length) throw Error("Cannot checkpoint an empty organism journal");
    checkDocument(dir, events); // Refuse to overwrite corrupted evidence.
    const state = fullState(identity, events);
    const body = {
      schema: 1, stateVersion: core.checkpoint_semantics_version(),
      identity, sequence: events.length,
      eventsDigest: digest(JSON.stringify(events)),
      state: snapshot(state), proof: proof(state),
    };
    const data = { ...body, digest: digest(JSON.stringify(body)) };
    if (Buffer.byteLength(JSON.stringify(data, null, 2) + "\n") > MAX_BYTES) {
      throw Error("Typed checkpoint exceeds byte limit");
    }
    // Verify typed round trip before persisting. Then write atomically.
    hydrate(data);
    writeAtomicJSON(path(dir), data);
    const verified = inspectOrganismCheckpoint(dir, { verifyFullReplay: true });
    return { created: true, sequence: data.sequence,
      digest: data.digest, fullReplayEquivalent: verified.fullReplayEquivalent };
  });
}
