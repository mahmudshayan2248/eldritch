// Lossless bounded journal checkpointing and replay proof.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readIdentity, readJournal, readJournalArchive, writeAtomicJSON,
  writeAtomicText, withExclusive } from "./store.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import * as organism from "../build/dev/javascript/eldritch_native/eldritch_native.mjs";

const ACK = "ARCHIVE_ELDRITCH_JOURNAL";
const MAX_SEGMENTS = 16;
const MAX_PER_SEGMENT = 256;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const sha = value => createHash("sha256").update(value).digest("hex");
const archiveFile = dir => join(dir, "chronicle-archive.json");
const hotFile = dir => join(dir, "chronicle.jsonl");

function validateCount(count) {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_PER_SEGMENT) {
    throw Error("Journal archive count must be 1–256 events");
  }
}
function typedProof(identity, events) {
  let state = organism.birth(identity);
  for (const event of events) state = organism.apply_event(state, event.kind, event.magnitude);
  const line = organism.status_line(state);
  const quarantined = organism.is_quarantined(state);
  return { line, quarantined,
    stateHash: sha(JSON.stringify([identity, line, quarantined])) };
}
const hotText = events => events.map(e => JSON.stringify(e) + "\n").join("");
export function inspectJournalCheckpoints(dir) {
  const identity = readIdentity(dir);
  const archive = readJournalArchive(dir);
  const events = readJournal(dir);
  for (const segment of archive.segments) {
    if (JSON.stringify(typedProof(identity.id, events.slice(0, segment.end))) !==
        JSON.stringify(segment.checkpoint)) {
      throw Error("Journal typed replay checkpoint mismatch");
    }
  }
  return {
    verified: true, identity: identity.id, events: events.length,
    archivedEvents: archive.events.length,
    activeEvents: events.length - archive.events.length,
    segments: archive.segments.map(s => ({ number: s.number, start: s.start,
      end: s.end, digest: s.digest, checkpointHash: s.checkpoint.stateHash })),
    archiveHead: archive.head, typedReplayEquivalent: true,
    sourceHistoryRetained: true, physicalPowerLossValidated: false,
  };
}

export function planJournalCompaction(dir, count = MAX_PER_SEGMENT) {
  validateCount(count);
  const verified = inspectJournalCheckpoints(dir);
  const archive = readJournalArchive(dir);
  const events = readJournal(dir);
  const raw = readFileSync(hotFile(dir), "utf8");
  const suffix = hotText(events.slice(archive.events.length));
  const needsFinalize = archive.segments.length > 0 && raw !== suffix;
  const capacityReached = archive.segments.length >= MAX_SEGMENTS;
  const candidate = Math.min(count, events.length - archive.events.length);
  return {
    ...verified, requested: count,
    wouldArchive: needsFinalize || capacityReached ? 0 : candidate,
    needsFinalize, capacityReached,
    archiveSlotsRemaining: MAX_SEGMENTS - archive.segments.length,
    hotBytes: Buffer.byteLength(raw),
    expectedHotBytesAfter: Buffer.byteLength(needsFinalize ? suffix :
      hotText(events.slice(archive.events.length + (capacityReached ? 0 : candidate)))),
    replayStatusHash: typedProof(verified.identity, events).stateHash,
    readOnly: true,
  };
}
