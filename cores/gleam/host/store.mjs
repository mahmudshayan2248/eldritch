// Node I/O adapter. All behavior decisions remain in typed Gleam.
import {
  mkdirSync, existsSync, readFileSync, writeFileSync, renameSync,
  openSync, closeSync, writeSync, fsyncSync, unlinkSync, statSync, lstatSync,
} from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { resolve, join, dirname } from "node:path";
import os from "node:os";

const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_SEGMENTS = 16;
const MAX_SEGMENT_EVENTS = 256;
const MAX_EVENTS = 100_000;
const ZERO = "0".repeat(64);
const sha256 = value => createHash("sha256").update(value).digest("hex");
const journalArchiveFile = directory => join(directory, "chronicle-archive.json");

// Legacy journals and archived journals expose exactly the same 1-based
// logical sequence. Archived events are immutable, not deleted.
function validateEvent(value, seq) {
  if (!value || value.seq !== seq || typeof value.kind !== "string" ||
      !Number.isSafeInteger(value.magnitude) || !Number.isSafeInteger(value.at) ||
      typeof value.id !== "string" || value.id.length > 128) {
    throw Error("Invalid journal record at position " + seq);
  }
}

export function dataDirectory() {
  return resolve(process.env.ELDRITCH_NATIVE_DATA || ".eldritch-native");
}

function parse(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(label + " is corrupt; restore from a backup"); }
}

function atomicText(file, text) {
  if (typeof text !== "string") throw Error("Atomic text must be UTF-8");
  const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, text,
      { encoding: "utf8", mode: 0o600, flag: "wx" });
    // Flush bytes before atomic rename; protect leases against abrupt power loss.
    const descriptor = openSync(tmp, "r");
    try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    renameSync(tmp, file);
    // Filesystem support for directory fsync differs by operating system.
    let folder;
    try {
      folder = openSync(dirname(file), "r");
      fsyncSync(folder);
    } catch (error) {
      if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF", "EISDIR", "EPERM", "EACCES"].includes(error.code)) {
        throw error;
      }
    } finally {
      if (folder !== undefined) closeSync(folder);
    }
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

function atomicJSON(file, object) {
  atomicText(file, JSON.stringify(object, null, 2) + "\n");
}

export function writeAtomicText(file, text) {
  atomicText(file, text);
}

export function initialize(directory = dataDirectory()) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const identityFile = join(directory, "identity.json");
  const journalFile = join(directory, "chronicle.jsonl");
  const scheduleFile = join(directory, "rhythms.json");
  const newIdentity = !existsSync(identityFile);
  if (newIdentity) {
    atomicJSON(identityFile, { id: "eldritch-" + randomUUID(), createdAt: Date.now(), schema: 1 });
  }
  if (!existsSync(journalFile)) {
    if (!newIdentity) {
      throw Error("Existing organism journal missing; restore verified backup");
    }
    writeFileSync(journalFile, "", { flag: "wx", mode: 0o600 });
  }
  if (!existsSync(scheduleFile)) {
    atomicJSON(scheduleFile, { heartbeat: {
      everyMs: 60_000, nextDueMs: Date.now(), enabled: true,
    } });
  }
  // Phase 7 migration: bind the safety interlock to the durable identity.
  // If its state later vanishes, NEVER silently recreate "running".
  let identity = readIdentity(directory);
  const safetyFile = join(directory, "resilience-state.json");
  if (identity.resilienceRequired === true) {
    if (!existsSync(safetyFile)) {
      throw new Error("Required safety interlock is missing; restore from backup");
    }
  } else {
    if (!existsSync(safetyFile)) {
      atomicJSON(safetyFile, {
        schema: 1, mode: "running", revision: 0,
        changedAt: null, reason: "genesis-default", audit: [],
      });
    }
    identity = { ...identity, resilienceRequired: true };
    atomicJSON(identityFile, identity);
  }
  return identity;
}

export function readIdentity(directory = dataDirectory()) {
  const doc = parse(readFileSync(join(directory, "identity.json"), "utf8"), "Identity");
  if (doc.schema !== 1 || typeof doc.id !== "string" ||
      !doc.id.startsWith("eldritch-")) {
    throw new Error("Unrecognized identity schema");
  }
  return doc;
}

// A single bounded, identity-bound manifest contains immutable event segments.
// The chain covers each segment's original event content, full typed replay
// checkpoint and previous segment digest. This is an integrity check rather
// than a signature against attackers who can rewrite the entire data root.
export function readJournalArchive(directory = dataDirectory()) {
  const identity = readIdentity(directory);
  const file = journalArchiveFile(directory);
  if (!existsSync(file)) {
    // lstat catches broken symlinks that existsSync intentionally follows.
    try {
      const dangling = lstatSync(file);
      if (dangling.isSymbolicLink()) throw Error("Journal archive must not be a symlink");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (identity.journalArchiveRequired === true) {
      throw Error("Required journal archive missing; restore verified backup");
    }
    return { schema: 1, identity: identity.id, segments: [], head: ZERO, events: [] };
  }
  const st = lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ARCHIVE_BYTES) {
    throw Error("Journal archive must be a bounded regular file");
  }
  const state = parse(readFileSync(file, "utf8"), "Journal archive");
  if (state?.schema !== 1 || state.identity !== identity.id ||
      !Array.isArray(state.segments) ||
      state.segments.length < 1 || state.segments.length > MAX_ARCHIVE_SEGMENTS) {
    throw Error("Journal archive schema or identity mismatch");
  }
  let previous = ZERO;
  let anchorCountFloor = 0;
  const all = [];
  for (const [index, segment] of state.segments.entries()) {
    if (!segment || typeof segment !== "object") throw Error("Invalid journal archive segment");
    const { digest, ...body } = segment;
    const checkpoint = body.checkpoint;
    const replayAnchor = body.replayAnchor;
    if (!Number.isSafeInteger(replayAnchor?.count) ||
        replayAnchor.count < body.end || replayAnchor.count > MAX_EVENTS ||
        replayAnchor.count < anchorCountFloor ||
        !/^[a-f0-9]{64}$/.test(replayAnchor.digest || "")) {
      throw Error("Journal retained-tail replay anchor invalid");
    }
    if (body.number !== index + 1 || body.previous !== previous ||
        body.start !== all.length + 1 ||
        !Array.isArray(body.events) || !body.events.length ||
        body.events.length > MAX_SEGMENT_EVENTS ||
        body.end !== all.length + body.events.length ||
        typeof checkpoint?.line !== "string" ||
        checkpoint.line.length > 512 ||
        typeof checkpoint.quarantined !== "boolean" ||
        !/^[a-f0-9]{64}$/.test(checkpoint.stateHash || "") ||
        sha256(JSON.stringify([identity.id, checkpoint.line, checkpoint.quarantined])) !==
          checkpoint.stateHash ||
        !/^[a-f0-9]{64}$/.test(digest || "") ||
        digest !== sha256(JSON.stringify(body))) {
      throw Error("Journal archive segment integrity mismatch");
    }
    for (const event of body.events) {
      validateEvent(event, all.length + 1);
      all.push(event);
    }
    previous = digest;
    anchorCountFloor = replayAnchor.count;
  }
  if (state.head !== previous) throw Error("Journal archive chain head mismatch");
  return { ...state, events: all };
}

export function readJournal(directory = dataDirectory()) {
  const archive = readJournalArchive(directory);
  const file = join(directory, "chronicle.jsonl");
  const size = statSync(file).size;
  if (size > MAX_JOURNAL_BYTES) {
    throw Error("Journal capacity exceeded; archive before continuing");
  }
  const source = readFileSync(file, "utf8");
  if (source && !source.endsWith("\n")) {
    throw Error("Incomplete final journal record; recovery is required");
  }
  const lines = source.split("\n").filter(Boolean);
  if (lines.length > MAX_EVENTS) {
    throw Error("Event count limit exceeded");
  }
  // A process can die after the archive rename but before the hot journal
  // rename. During this recoverable window the same events appear in both
  // files: validate exact duplicates instead of reapplying them.
  const events = [...archive.events];
  let previousHot = null;
  for (const line of lines) {
    const value = parse(line, "Journal record");
    const seq = value?.seq;
    if (!Number.isSafeInteger(seq) || seq < 1 ||
        previousHot !== null && seq !== previousHot + 1) {
      throw Error("Hot journal sequence is not contiguous");
    }
    validateEvent(value, seq);
    previousHot = seq;
    if (seq <= archive.events.length) {
      if (JSON.stringify(value) !== JSON.stringify(archive.events[seq - 1])) {
        throw Error("Hot journal/archive overlap integrity mismatch");
      }
    } else if (seq === events.length + 1) {
      events.push(value);
    } else {
      throw Error("Journal sequence gap after archive");
    }
  }
  if (events.length > MAX_EVENTS) throw Error("Event count limit exceeded");
  // Each segment seals the complete logical stream that existed at its
  // creation, including the then-unarchived suffix. Verify each historical
  // high-water mark by extending one SHA-256 stream, not by serializing and
  // rehashing the full prefix once per archive (quadratic over segments).
  // hash.copy() closes the JSON array without disturbing the rolling hash.
  const anchors = archive.segments.map(({ replayAnchor }) => replayAnchor);
  if (anchors.length) {
    const digest = createHash("sha256").update("[");
    let next = 0;
    for (let i = 0; i < events.length && next < anchors.length; i++) {
      if (i) digest.update(",");
      digest.update(JSON.stringify(events[i]));
      while (next < anchors.length && anchors[next].count === i + 1) {
        if (digest.copy().update("]").digest("hex") !== anchors[next].digest) {
          throw Error("Journal retained-tail replay anchor mismatch");
        }
        next++;
      }
    }
    if (next !== anchors.length) {
      throw Error("Journal retained-tail replay anchor mismatch");
    }
  }
  return events;
}

export function appendJournal(directory, record) {
  const file = join(directory, "chronicle.jsonl");
  // Require a complete, valid archive before any new append, and preserve
  // the global sequence across hot-journal compaction.
  if (record?.seq !== readJournal(directory).length + 1) {
    throw Error("Journal append sequence mismatch");
  }
  const line = JSON.stringify(record) + "\n";
  if (statSync(file).size + Buffer.byteLength(line, "utf8") > MAX_JOURNAL_BYTES) {
    throw Error("Journal capacity exceeded");
  }
  const fd = openSync(file, "a", 0o600);
  try {
    writeSync(fd, line, null, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function readRhythms(directory = dataDirectory()) {
  const data = parse(readFileSync(join(directory, "rhythms.json"), "utf8"), "Rhythms");
  const item = data?.heartbeat;
  if (!item || !Number.isSafeInteger(item.everyMs) || item.everyMs < 1000 ||
      !Number.isSafeInteger(item.nextDueMs) || typeof item.enabled !== "boolean") {
    throw new Error("Heartbeat rhythm is invalid");
  }
  return data;
}

export function writeRhythms(directory, value) {
  atomicJSON(join(directory, "rhythms.json"), value);
}

export function withExclusive(directory, fn) {
  const file = join(directory, "runtime.lock");
  const acquire = () => {
    const fd = openSync(file, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(),
                                     started: Date.now() }), null, "utf8");
      fsyncSync(fd);
    } finally { closeSync(fd); }
  };
  try { acquire(); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const stat = statSync(file);
    if (Date.now() - stat.mtimeMs < 30_000) {
      throw new Error("Another ELDRITCH process currently holds the lock");
    }
    const owner = parse(readFileSync(file, "utf8"), "Lock");
    if (owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid)) {
      throw new Error("Lock owner cannot be verified");
    }
    try {
      process.kill(owner.pid, 0);
      throw new Error("Active process still holds ELDRITCH lock");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    unlinkSync(file);
    acquire();
  }
  try { return fn(); }
  finally { if (existsSync(file)) unlinkSync(file); }
}

export function readJsonFile(file, label = "JSON file") {
  return parse(readFileSync(file, "utf8"), label);
}

export function writeAtomicJSON(file, object) {
  atomicJSON(file, object);
}
