// Lossless bounded journal checkpointing and replay proof.
import { readFileSync, existsSync, statSync } from "node:fs";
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
function proofForState(identity, state) {
  const line = organism.status_line(state);
  const quarantined = organism.is_quarantined(state);
  return { line, quarantined,
    stateHash: sha(JSON.stringify([identity, line, quarantined])) };
}
function typedProof(identity, events) {
  let state = organism.birth(identity);
  for (const event of events) {
    state = organism.apply_event(state, event.kind, event.magnitude);
  }
  return proofForState(identity, state);
}
const hotText = events => events.map(e => JSON.stringify(e) + "\n").join("");

// Recompute every archived typed checkpoint in a SINGLE forward replay.
// Previous code restarted Gleam replay at Genesis for each checkpoint,
// repeating old transitions once per segment as the archive filled.
function verifyReplay(identity, events, segments) {
  let state = organism.birth(identity);
  let checkpoint = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    state = organism.apply_event(state, event.kind, event.magnitude);
    if (checkpoint < segments.length && segments[checkpoint].end === i + 1) {
      if (JSON.stringify(proofForState(identity, state)) !==
          JSON.stringify(segments[checkpoint].checkpoint)) {
        throw Error("Journal typed replay checkpoint mismatch");
      }
      checkpoint++;
    }
  }
  if (checkpoint !== segments.length) {
    throw Error("Journal typed replay checkpoint mismatch");
  }
  return proofForState(identity, state);
}

function verifiedInspection(dir) {
  const identity = readIdentity(dir);
  const archive = readJournalArchive(dir);
  const events = readJournal(dir);
  const finalProof = verifyReplay(identity.id, events, archive.segments);
  const archiveBytes = existsSync(archiveFile(dir)) ? statSync(archiveFile(dir)).size : 0;
  const report = {
    verified: true, identity: identity.id, events: events.length,
    archivedEvents: archive.events.length,
    activeEvents: events.length - archive.events.length,
    segments: archive.segments.map(s => ({ number: s.number, start: s.start,
      end: s.end, digest: s.digest, checkpointHash: s.checkpoint.stateHash })),
    archiveHead: archive.head, typedReplayEquivalent: true,
    sourceHistoryRetained: true, physicalPowerLossValidated: false,
    archiveBytes, archiveByteCapacity: MAX_ARCHIVE_BYTES,
    archiveSlotsRemaining: MAX_SEGMENTS - archive.segments.length,
    replayTransitionsVerified: events.length,
  };
  return { identity, archive, events, finalProof, report };
}

export function inspectJournalCheckpoints(dir) {
  return verifiedInspection(dir).report;
}

export function planJournalCompaction(dir, count = MAX_PER_SEGMENT) {
  validateCount(count);
  const { archive, events, report, finalProof } = verifiedInspection(dir);
  const raw = readFileSync(hotFile(dir), "utf8");
  const suffix = hotText(events.slice(archive.events.length));
  const needsFinalize = archive.segments.length > 0 && raw !== suffix;
  const capacityReached = archive.segments.length >= MAX_SEGMENTS;
  const candidate = Math.min(count, events.length - archive.events.length);
  return {
    ...report, requested: count,
    wouldArchive: needsFinalize || capacityReached ? 0 : candidate,
    needsFinalize, capacityReached,
    hotBytes: Buffer.byteLength(raw),
    expectedHotBytesAfter: Buffer.byteLength(needsFinalize ? suffix :
      hotText(events.slice(archive.events.length + (capacityReached ? 0 : candidate)))),
    replayStatusHash: finalProof.stateHash,
    readOnly: true,
  };
}

export function archiveJournal(dir, acknowledgement, count = MAX_PER_SEGMENT) {
  if (acknowledgement !== ACK) {
    throw Error("Explicit " + ACK + " acknowledgement required");
  }
  validateCount(count);
  return withExclusive(dir, () => {
    if (interlockStatus(dir).workAllowed) {
      throw Error("Pause ELDRITCH before journal archival");
    }
    const { archive, events, identity } = verifiedInspection(dir);
    const oldDigest = sha(JSON.stringify(events));
    const raw = readFileSync(hotFile(dir), "utf8");
    const suffix = hotText(events.slice(archive.events.length));
    const identityFile = join(dir, "identity.json");
    if (archive.segments.length && raw !== suffix) {
      // A prior process already committed the new archive but crashed
      // before rewriting the hot journal. Finish that commit first.
      if (identity.journalArchiveRequired !== true) {
        writeAtomicJSON(identityFile, { ...identity, journalArchiveRequired: true });
      }
      writeAtomicText(hotFile(dir), suffix);
      if (sha(JSON.stringify(readJournal(dir))) !== oldDigest) {
        throw Error("Journal finalization replay integrity mismatch");
      }
      return { archived: 0, finalized: true,
        archivedTotal: archive.events.length, logicalEvents: events.length,
        typedReplayEquivalent: inspectJournalCheckpoints(dir).verified };
    }
    const remaining = events.length - archive.events.length;
    if (!remaining) return { archived: 0, finalized: false,
      archivedTotal: archive.events.length, logicalEvents: events.length,
      typedReplayEquivalent: true };
    if (archive.segments.length >= MAX_SEGMENTS) {
      throw Error("Journal archive capacity reached; verified migration required");
    }
    const selected = events.slice(archive.events.length,
      archive.events.length + Math.min(count, remaining));
    const end = archive.events.length + selected.length;
    const body = {
      number: archive.segments.length + 1,
      previous: archive.head,
      start: archive.events.length + 1, end,
      events: selected,
      replayAnchor: { count: events.length, digest: oldDigest },
      checkpoint: typedProof(identity.id, events.slice(0, end)),
    };
    const segment = { ...body, digest: sha(JSON.stringify(body)) };
    const next = {
      schema: 1, identity: identity.id,
      segments: [...archive.segments, segment], head: segment.digest,
    };
    if (Buffer.byteLength(JSON.stringify(next, null, 2) + "\n") > MAX_ARCHIVE_BYTES) {
      throw Error("Journal archive byte capacity reached");
    }
    // Filesystem crash ordering is mandatory: persist full prefix first.
    writeAtomicJSON(archiveFile(dir), next);
    if (identity.journalArchiveRequired !== true) {
      writeAtomicJSON(identityFile, { ...identity, journalArchiveRequired: true });
    }
    writeAtomicText(hotFile(dir), hotText(events.slice(end)));
    if (sha(JSON.stringify(readJournal(dir))) !== oldDigest) {
      throw Error("Journal compaction replay integrity mismatch");
    }
    inspectJournalCheckpoints(dir);
    return { archived: selected.length, finalized: true,
      archivedTotal: end, logicalEvents: events.length,
      segmentDigest: segment.digest, typedReplayEquivalent: true };
  });
}
