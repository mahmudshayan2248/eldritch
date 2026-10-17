// Optional rebuildable hot-journal range index. NEVER a source of truth for
// organism replay, writable sequence checks, decisions or backups.
// Indexed reads check selected physical chunks against a previously
// full-verified snapshot; they do not attest the unselected history.
import {
  existsSync, lstatSync, readFileSync, openSync, readSync, closeSync, fstatSync,
  constants,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  readIdentity, readJournal, readJournalArchive, readJsonFile,
  writeAtomicJSON, withExclusive,
} from "./store.mjs";
import { interlockStatus } from "./resilience-state.mjs";

const FILE = "chronicle-range-index.json";
const ACK = "BUILD_JOURNAL_RANGE_INDEX";
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const MAX_CHUNK_EVENTS = 64;
const MAX_CHUNKS = 2048;
const MAX_QUERY = 200;
const MAX_HOT_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_SEGMENTS = 16;
const archivePath = dir => join(dir, "chronicle-archive.json");
const HEX = /^[a-f0-9]{64}$/;
const sha = data => createHash("sha256").update(data).digest("hex");
const path = dir => join(dir, FILE);
const hotPath = dir => join(dir, "chronicle.jsonl");

function regularStat(file, label, bound) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > bound) {
    throw Error(label + " must be a bounded regular file");
  }
  return stat;
}
function signature(stat) {
  return {
    size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    ino: stat.ino, dev: stat.dev,
  };
}
function matchesSignature(stat, expected) {
  const now = signature(stat);
  return Object.keys(now).every(key => now[key] === expected[key]);
}
function assertEvent(row, sequence) {
  if (!row || row.seq !== sequence || typeof row.id !== "string" ||
      row.id.length < 1 || row.id.length > 128 ||
      typeof row.kind !== "string" || !row.kind ||
      !Number.isSafeInteger(row.at) ||
      !Number.isSafeInteger(row.magnitude)) {
    throw Error("Indexed journal record is malformed");
  }
}
function rawChunks(raw, startingSequence, expected = null) {
  const chunks = [];
  let cursor = 0;
  let sequence = startingSequence;
  let firstOffset = 0;
  let firstSequence = sequence;
  let events = 0;

  function complete(endOffset) {
    if (!events) return;
    if (chunks.length >= MAX_CHUNKS) throw Error("Journal index chunk capacity exceeded");
    const bytes = endOffset - firstOffset;
    const data = raw.subarray(firstOffset, endOffset);
    chunks.push({
      start: firstSequence, end: sequence - 1,
      offset: firstOffset, bytes, digest: sha(data),
    });
    firstOffset = endOffset;
    firstSequence = sequence;
    events = 0;
  }
  while (cursor < raw.length) {
    const newline = raw.indexOf(10, cursor);
    if (newline < 0) throw Error("Incomplete hot journal record");
    const end = newline + 1;
    const length = end - cursor;
    if (length > MAX_CHUNK_BYTES) throw Error("Indexed journal record exceeds byte limit");
    if (events && (events >= MAX_CHUNK_EVENTS ||
        end - firstOffset > MAX_CHUNK_BYTES)) {
      complete(cursor);
    }
    let row;
    try { row = JSON.parse(raw.subarray(cursor, newline).toString("utf8")); }
    catch { throw Error("Invalid hot journal record during indexing"); }
    assertEvent(row, sequence);
    if (expected && JSON.stringify(row) !==
        JSON.stringify(expected[sequence - startingSequence])) {
      throw Error("Hot journal is not a canonical verified suffix");
    }
    sequence++;
    events++;
    cursor = end;
  }
  complete(cursor);
  return { chunks, count: sequence - startingSequence };
}
// The archive remains one bounded JSON manifest. These logical locators
// identify verified manifest segments, not random physical byte offsets.
function archiveLocators(archive) {
  return archive.segments.map(segment => ({
    number: segment.number, start: segment.start, end: segment.end,
    digest: segment.digest, eventDigest: sha(JSON.stringify(segment.events)),
  }));
}
function archivedMetadata(dir, archive) {
  if (!archive.segments.length) return null;
  return signature(regularStat(archivePath(dir), "Journal archive", MAX_ARCHIVE_BYTES));
}
function verifyArchivedLocators(index, archive) {
  if (index.schema !== 2) {
    throw Error("Archived range index requires schema 2; rebuild while paused");
  }
  if (JSON.stringify(archiveLocators(archive)) !==
      JSON.stringify(index.archiveSegments)) {
    throw Error("Journal archived range locator integrity mismatch");
  }
}
function load(dir) {
  const file = path(dir);
  if (!existsSync(file)) {
    // existsSync follows links, so a dangling symlink must fail closed.
    try { regularStat(file, "Journal index", MAX_INDEX_BYTES); }
    catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  regularStat(file, "Journal index", MAX_INDEX_BYTES);
  const value = readJsonFile(file, "Journal range index");
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Error("Invalid journal range index schema");
  }
  const { digest, ...body } = value;
  if (!HEX.test(digest || "") || sha(JSON.stringify(body)) !== digest ||
      ![1, 2].includes(body.schema) || typeof body.identity !== "string" ||
      !body.identity.startsWith("eldritch-") ||
      !Number.isSafeInteger(body.archiveCount) || body.archiveCount < 0 ||
      !HEX.test(body.archiveHead || "") ||
      !Number.isSafeInteger(body.startSequence) ||
      body.startSequence !== body.archiveCount + 1 ||
      !Number.isSafeInteger(body.count) || body.count < 0 ||
      !Number.isSafeInteger(body.bytes) ||
      body.bytes < 0 || body.bytes > MAX_HOT_BYTES ||
      !HEX.test(body.hotDigest || "") ||
      !body.signature || typeof body.signature !== "object" ||
      !["size", "mtimeMs", "ctimeMs", "ino", "dev"]
        .every(field => typeof body.signature[field] === "number" &&
               Number.isFinite(body.signature[field]) &&
               body.signature[field] >= 0) ||
      body.signature.size !== body.bytes ||
      !Array.isArray(body.chunks) || body.chunks.length > MAX_CHUNKS) {
    throw Error("Invalid journal range index schema or checksum");
  }
  if (body.schema === 2) {
    const entries = body.archiveSegments;
    if (!Array.isArray(entries) || entries.length > MAX_ARCHIVE_SEGMENTS ||
        (body.archiveCount === 0) !== (entries.length === 0)) {
      throw Error("Invalid archived index locator schema");
    }
    if (body.archiveCount === 0) {
      if (body.archiveSignature !== null) {
        throw Error("Invalid absent archive locator signature");
      }
    } else if (!body.archiveSignature ||
        !["size", "mtimeMs", "ctimeMs", "ino", "dev"]
          .every(field => typeof body.archiveSignature[field] === "number" &&
            Number.isFinite(body.archiveSignature[field]) &&
            body.archiveSignature[field] >= 0) ||
        body.archiveSignature.size > MAX_ARCHIVE_BYTES) {
      throw Error("Invalid archived index locator signature");
    }
    let archiveSequence = 1;
    for (const [index, item] of entries.entries()) {
      if (!item || item.number !== index + 1 ||
          item.start !== archiveSequence ||
          !Number.isSafeInteger(item.end) || item.end < item.start ||
          item.end - item.start >= 256 ||
          !HEX.test(item.digest || "") ||
          !HEX.test(item.eventDigest || "")) {
        throw Error("Invalid archived index locator boundaries");
      }
      archiveSequence = item.end + 1;
    }
    if (archiveSequence !== body.archiveCount + 1) {
      throw Error("Archived index locator total is inconsistent");
    }
  }
  let nextSequence = body.startSequence;
  let nextOffset = 0;
  for (const chunk of body.chunks) {
    if (!chunk || chunk.start !== nextSequence ||
        !Number.isSafeInteger(chunk.end) || chunk.end < chunk.start ||
        chunk.end - chunk.start + 1 > MAX_CHUNK_EVENTS ||
        chunk.offset !== nextOffset ||
        !Number.isSafeInteger(chunk.bytes) ||
        chunk.bytes < 1 || chunk.bytes > MAX_CHUNK_BYTES ||
        !HEX.test(chunk.digest || "")) {
      throw Error("Journal range index has invalid chunk boundaries");
    }
    nextOffset += chunk.bytes;
    nextSequence = chunk.end + 1;
  }
  if (nextOffset !== body.bytes ||
      nextSequence !== body.startSequence + body.count ||
      (body.count === 0) !== (body.chunks.length === 0)) {
    throw Error("Journal range index has invalid final bounds");
  }
  return value;
}
function sourceState(dir, index) {
  const identity = readIdentity(dir);
  const archive = readJournalArchive(dir);
  const fileStat = regularStat(hotPath(dir), "Hot journal", MAX_HOT_BYTES);
  const sameArchive = identity.id === index.identity &&
    archive.head === index.archiveHead &&
    archive.events.length === index.archiveCount &&
    (index.schema !== 2 || (
      index.archiveCount === 0 ||
      matchesSignature(
        regularStat(archivePath(dir), "Journal archive", MAX_ARCHIVE_BYTES),
        index.archiveSignature)));
  return {
    fileStat,
    stale: !sameArchive || !matchesSignature(fileStat, index.signature),
  };
}

export function journalIndexStatus(dir) {
  const index = load(dir);
  if (!index) return {
    present: false, rebuildable: true,
    fullHistoryVerified: false, readOnly: true,
  };
  const { stale } = sourceState(dir, index);
  return {
    present: true, stale, rebuildable: true, readOnly: true,
    identity: index.identity, hotEvents: index.count,
    indexedArchivedEvents: index.schema === 2 ? index.archiveCount : 0,
    archiveLocators: index.schema === 2 ? index.archiveSegments.length : 0,
    archiveRangeSupported: index.schema === 2,
    startSequence: index.startSequence, hotBytes: index.bytes,
    chunks: index.chunks.length, snapshotDigest: index.digest,
    verification: "metadata-and-archive-only",
    fullHistoryVerified: false,
  };
}

function assertFresh(dir, index) {
  const { stale } = sourceState(dir, index);
  if (stale) throw Error("Journal range index is stale; rebuild from verified history");
}
function proveContent(index, raw) {
  if (raw.length !== index.bytes || sha(raw) !== index.hotDigest) {
    throw Error("Journal range index full hot-content proof mismatch");
  }
  const rebuilt = rawChunks(raw, index.startSequence);
  if (rebuilt.count !== index.count ||
      JSON.stringify(rebuilt.chunks) !== JSON.stringify(index.chunks)) {
    throw Error("Journal range index chunk proof mismatch");
  }
}

export function verifyJournalRangeIndex(dir) {
  const index = load(dir);
  if (!index) throw Error("Journal range index is missing; build while paused");
  assertFresh(dir, index);
  // This command is intentionally a FULL authoritative integrity check.
  const history = readJournal(dir);
  const raw = readFileSync(hotPath(dir));
  proveContent(index, raw);
  if (index.schema === 2) {
    verifyArchivedLocators(index, readJournalArchive(dir));
  }
  if (history.length !== index.archiveCount + index.count) {
    throw Error("Journal range index logical-history count mismatch");
  }
  const indexed = rawChunks(raw, index.startSequence,
    history.slice(index.archiveCount));
  if (indexed.count !== index.count) {
    throw Error("Journal range index cannot reproduce verified history");
  }
  return {
    verified: true, fullHistoryVerified: true, sourceHistoryRetained: true,
    events: history.length, indexedEvents: index.count,
    archivedEventsIndexed: index.schema === 2 ? index.archiveCount : 0,
    indexedChunks: index.chunks.length, snapshotDigest: index.digest,
    readOnly: true,
  };
}

export function buildJournalRangeIndex(dir, acknowledgement) {
  if (acknowledgement !== ACK) {
    throw Error("Explicit " + ACK + " acknowledgement required");
  }
  return withExclusive(dir, () => {
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before creating range index");
    }
    const identity = readIdentity(dir);
    const history = readJournal(dir);
    const archive = readJournalArchive(dir);
    const file = hotPath(dir);
    const before = regularStat(file, "Hot journal", MAX_HOT_BYTES);
    const raw = readFileSync(file);
    if (!matchesSignature(regularStat(file, "Hot journal", MAX_HOT_BYTES),
        signature(before))) {
      throw Error("Hot journal changed during range-index construction");
    }
    // Overlap is valid during crash recovery but cannot be indexed as a
    // stable hot suffix: finish the interrupted journal compaction first.
    const rebuilt = rawChunks(raw, archive.events.length + 1,
      history.slice(archive.events.length));
    if (rebuilt.count !== history.length - archive.events.length) {
      throw Error("Hot journal requires archive finalization before indexing");
    }
    const body = {
      schema: 2, identity: identity.id,
      archiveCount: archive.events.length, archiveHead: archive.head,
      archiveSignature: archivedMetadata(dir, archive),
      archiveSegments: archiveLocators(archive),
      startSequence: archive.events.length + 1,
      count: rebuilt.count, bytes: raw.length, hotDigest: sha(raw),
      signature: signature(before), chunks: rebuilt.chunks,
    };
    const value = { ...body, digest: sha(JSON.stringify(body)) };
    if (Buffer.byteLength(JSON.stringify(value, null, 2) + "\n") > MAX_INDEX_BYTES) {
      throw Error("Journal range index exceeds byte budget");
    }
    // The index is an optional atomic sidecar; crash/rollback leaves either
    // the previous generation (possibly stale) or this verified generation.
    writeAtomicJSON(path(dir), value);
    return {
      built: true, indexedEvents: value.count, chunks: value.chunks.length,
      archivedEventsIndexed: value.archiveCount,
      archiveLocators: value.archiveSegments.length,
      snapshotDigest: value.digest, sourceHistoryRetained: true,
      fullHistoryVerifiedBeforeWrite: true,
    };
  });
}

export function readIndexedHotRange(dir, startSequence, limit = 50) {
  if (!Number.isSafeInteger(startSequence) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_QUERY) {
    throw Error("Indexed range requires safe integer sequence and 1–200 limit");
  }
  const index = load(dir);
  if (!index) throw Error("Journal range index is missing; build while paused");
  const endSequence = startSequence + limit - 1;
  if (!Number.isSafeInteger(endSequence) ||
      startSequence < index.startSequence ||
      endSequence >= index.startSequence + index.count) {
    throw Error("Indexed range is outside the hot journal; use authoritative history");
  }
  assertFresh(dir, index);
  const file = hotPath(dir);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(file, flags);
  const output = [];
  try {
    if (!matchesSignature(fstatSync(fd), index.signature)) {
      throw Error("Hot journal changed before indexed range read");
    }
    for (const chunk of index.chunks) {
      if (chunk.end < startSequence || chunk.start > endSequence) continue;
      const buffer = Buffer.alloc(chunk.bytes);
      const read = readSync(fd, buffer, 0, chunk.bytes, chunk.offset);
      if (read !== chunk.bytes || sha(buffer) !== chunk.digest) {
        throw Error("Indexed hot journal chunk integrity mismatch");
      }
      const rows = buffer.toString("utf8").split("\n");
      if (rows.at(-1) !== "") throw Error("Incomplete indexed chunk");
      rows.pop();
      if (rows.length !== chunk.end - chunk.start + 1) {
        throw Error("Indexed chunk event count mismatch");
      }
      for (let offset = 0; offset < rows.length; offset++) {
        let event;
        try { event = JSON.parse(rows[offset]); }
        catch { throw Error("Indexed chunk record is corrupt"); }
        assertEvent(event, chunk.start + offset);
        if (event.seq >= startSequence && event.seq <= endSequence) {
          output.push(event);
        }
      }
    }
    if (!matchesSignature(fstatSync(fd), index.signature) ||
        !matchesSignature(regularStat(file, "Hot journal", MAX_HOT_BYTES),
          index.signature)) {
      throw Error("Hot journal changed during indexed range read");
    }
  } finally { closeSync(fd); }
  if (output.length !== limit) throw Error("Indexed range returned incomplete evidence");
  return {
    events: output, count: output.length, startSequence, endSequence,
    scope: "selected-physical-chunks", fullHistoryVerified: false,
    sourceHistoryRetained: true, snapshotDigest: index.digest,
  };
}


function requestedRange(startSequence, limit) {
  if (!Number.isSafeInteger(startSequence) || startSequence < 1 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_QUERY ||
      !Number.isSafeInteger(startSequence + limit - 1)) {
    throw Error("Indexed range requires positive safe sequence and 1–200 limit");
  }
  return startSequence + limit - 1;
}

// Read-only archive inspection. The original archive is a bounded JSON
// manifest, NOT a physically chunked archive, so this necessarily reads
// and verifies every archive segment before selecting an indexed range.
// It does NOT read/verify the current hot JSONL or replay the typed organism.
export function readIndexedArchivedRange(dir, startSequence, limit = 50) {
  const endSequence = requestedRange(startSequence, limit);
  const index = load(dir);
  if (!index) throw Error("Journal range index is missing; build while paused");
  if (index.schema !== 2) {
    throw Error("Archived range index requires schema 2; rebuild while paused");
  }
  if (endSequence > index.archiveCount) {
    throw Error("Indexed archived range is outside archived history");
  }
  assertFresh(dir, index);
  const archive = readJournalArchive(dir);
  verifyArchivedLocators(index, archive);
  const output = [];
  const touched = [];
  for (const [ordinal, locator] of index.archiveSegments.entries()) {
    if (locator.end < startSequence || locator.start > endSequence) continue;
    const segment = archive.segments[ordinal];
    if (segment.start !== locator.start || segment.end !== locator.end ||
        segment.digest !== locator.digest ||
        sha(JSON.stringify(segment.events)) !== locator.eventDigest) {
      throw Error("Indexed archive segment proof mismatch");
    }
    touched.push(locator.number);
    for (const row of segment.events) {
      if (row.seq >= startSequence && row.seq <= endSequence) {
        assertEvent(row, row.seq);
        output.push(row);
      }
    }
  }
  if (output.length !== limit ||
      output[0].seq !== startSequence ||
      output.at(-1).seq !== endSequence) {
    throw Error("Indexed archived range returned incomplete evidence");
  }
  // The index, hot file and original manifest must remain from the same
  // generation for the entire read. A concurrent append/compaction is
  // rejected, even though these queries are read-only.
  assertFresh(dir, index);
  if (load(dir)?.digest !== index.digest) {
    throw Error("Journal range index changed during archived range read");
  }
  return {
    events: output, count: limit, startSequence, endSequence,
    archivedSegmentsChecked: archive.segments.length,
    indexedSegmentsSelected: touched,
    scope: "fully-verified-archive-manifest-selected-segments",
    archiveIntegrityVerified: true,
    fullHistoryVerified: false,
    typedReplayVerified: false,
    sourceHistoryRetained: true, snapshotDigest: index.digest,
  };
}

// Convenience read-only range covering an archive/hot boundary. Both
// component readers retain their existing bounded verification and
// source-generation checks. No source path is used for durable decisions.
export function readIndexedLogicalRange(dir, startSequence, limit = 50) {
  const endSequence = requestedRange(startSequence, limit);
  const index = load(dir);
  if (!index) throw Error("Journal range index is missing; build while paused");
  const total = index.archiveCount + index.count;
  if (endSequence > total) {
    throw Error("Indexed logical range exceeds known history");
  }
  if (index.schema !== 2 && startSequence <= index.archiveCount) {
    throw Error("Archived range index requires schema 2; rebuild while paused");
  }
  assertFresh(dir, index);
  const fromArchive = startSequence <= index.archiveCount ?
    Math.min(limit, index.archiveCount - startSequence + 1) : 0;
  const fromHot = limit - fromArchive;
  const older = fromArchive ?
    readIndexedArchivedRange(dir, startSequence, fromArchive) : null;
  const newer = fromHot ?
    readIndexedHotRange(dir, startSequence + fromArchive, fromHot) : null;
  const events = [...(older?.events ?? []), ...(newer?.events ?? [])];
  if (events.length !== limit || events[0].seq !== startSequence ||
      events.at(-1).seq !== endSequence) {
    throw Error("Indexed logical range continuity mismatch");
  }
  assertFresh(dir, index);
  if (load(dir)?.digest !== index.digest) {
    throw Error("Journal range index changed during logical range read");
  }
  return {
    events, count: limit, startSequence, endSequence,
    archivedEvents: fromArchive, hotEvents: fromHot,
    scope: "verified-archive-manifest-and-selected-hot-chunks",
    archiveIntegrityVerified: fromArchive > 0,
    fullHistoryVerified: false, typedReplayVerified: false,
    sourceHistoryRetained: true, snapshotDigest: index.digest,
  };
}
