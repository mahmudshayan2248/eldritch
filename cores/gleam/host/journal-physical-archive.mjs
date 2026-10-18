// Non-authoritative, physically addressable copies of archived journal
// segments. Original monolithic archive + hot journal stay authoritative.
// Build is paused-only, explicit and non-destructive. Reads verify only
// selected files against a fully verified *prior* generation's catalog.
import {
  lstatSync, fstatSync, readdirSync, mkdirSync, readFileSync, writeFileSync,
  existsSync, openSync, closeSync, fsyncSync, linkSync, unlinkSync, constants,
} from "node:fs";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import {
  readIdentity, readJournal, readJournalArchive, readJsonFile,
  writeAtomicJSON, withExclusive,
} from "./store.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import { inspectJournalCheckpoints } from "./journal-checkpoints.mjs";

const FOLDER = "chronicle-segments";
const CATALOG = "catalog.json";
const ACK = "BUILD_PHYSICAL_ARCHIVE_SEGMENTS";
const MAX_SEGMENTS = 16;
const MAX_SEGMENT_EVENTS = 256;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_CATALOG_BYTES = 128 * 1024;
const MAX_FOLDER_FILES = 64;
const MAX_RANGE = 200;
const HASH = /^[a-f0-9]{64}$/;
const SIGNATURE_FIELDS = ["size", "mtimeMs", "ctimeMs", "ino", "dev"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const rootPath = dir => join(dir, FOLDER);
const catalogPath = dir => join(rootPath(dir), CATALOG);
const sourcePath = dir => join(dir, "chronicle-archive.json");
const segmentName = segment =>
  "segment-" + String(segment.number).padStart(4, "0") +
  "-" + segment.digest + ".json";

function statFile(path, label, bound) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink() || st.size > bound) {
    throw Error(label + " must be a bounded regular file");
  }
  return st;
}
function signature(stat) {
  return Object.fromEntries(SIGNATURE_FIELDS.map(field => [field, stat[field]]));
}
function validSignature(sig) {
  return sig && typeof sig === "object" &&
    SIGNATURE_FIELDS.every(field => typeof sig[field] === "number" &&
      Number.isFinite(sig[field]) && sig[field] >= 0);
}
function equalSignature(stat, recorded) {
  return SIGNATURE_FIELDS.every(field => stat[field] === recorded[field]);
}
function ensureRoot(dir, create = false) {
  const root = rootPath(dir);
  let st;
  try { st = lstatSync(root); }
  catch (e) {
    if (e.code !== "ENOENT") throw e;
    if (!create) return false;
    mkdirSync(root, { mode: 0o700 });
    st = lstatSync(root);
  }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw Error("Physical archive segment root must be a real directory");
  }
  const files = readdirSync(root);
  if (files.length > MAX_FOLDER_FILES) {
    throw Error("Physical archive segment root file budget exceeded");
  }
  for (const name of files) {
    if (name !== CATALOG &&
        !/^segment-[0-9]{4}-[a-f0-9]{64}\.json$/.test(name) &&
        !/^\.[a-f0-9-]+\.tmp$/.test(name) &&
        !/^catalog\.json\.[0-9]+\.[a-f0-9-]+\.tmp$/.test(name)) {
      throw Error("Unexpected file in physical archive segment root");
    }
  }
  return true;
}
function loadCatalog(dir) {
  if (!ensureRoot(dir)) return null;
  const file = catalogPath(dir);
  let st;
  try { st = statFile(file, "Physical archive catalog", MAX_CATALOG_BYTES); }
  catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const catalog = readJsonFile(file, "Physical archive catalog");
  if (!catalog || typeof catalog !== "object" ||
      Array.isArray(catalog)) throw Error("Physical archive catalog invalid");
  const { digest, ...body } = catalog;
  if (catalog.schema !== 1 || !HASH.test(digest || "") ||
      sha(JSON.stringify(body)) !== digest ||
      typeof catalog.identity !== "string" ||
      !catalog.identity.startsWith("eldritch-") ||
      !HASH.test(catalog.sourceDigest || "") ||
      !HASH.test(catalog.archiveHead || "") ||
      !validSignature(catalog.sourceSignature) ||
      catalog.sourceSignature.size > MAX_SOURCE_BYTES ||
      !Array.isArray(catalog.entries) ||
      !catalog.entries.length || catalog.entries.length > MAX_SEGMENTS ||
      !Number.isSafeInteger(catalog.archiveCount) ||
      catalog.archiveCount < 1 || catalog.archiveCount > MAX_SEGMENTS * MAX_SEGMENT_EVENTS) {
    throw Error("Physical archive catalog integrity mismatch");
  }
  let expected = 1;
  let previous = "0".repeat(64);
  for (const [index, entry] of catalog.entries.entries()) {
    if (!entry || entry.number !== index + 1 ||
        !Number.isSafeInteger(entry.start) || entry.start !== expected ||
        !Number.isSafeInteger(entry.end) || entry.end < entry.start ||
        entry.end - entry.start + 1 > MAX_SEGMENT_EVENTS ||
        !HASH.test(entry.digest || "") ||
        !HASH.test(entry.sha256 || "") ||
        entry.previous !== previous ||
        entry.file !== segmentName(entry) ||
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 1 || entry.bytes > MAX_SOURCE_BYTES) {
      throw Error("Physical archive catalog segment bounds mismatch");
    }
    expected = entry.end + 1;
    previous = entry.digest;
  }
  if (expected !== catalog.archiveCount + 1 ||
      previous !== catalog.archiveHead) {
    throw Error("Physical archive catalog chain mismatch");
  }
  return catalog;
}
function sourceVersion(dir, catalog) {
  const identity = readIdentity(dir);
  if (identity.id !== catalog.identity) {
    throw Error("Physical archive catalog identity mismatch");
  }
  let st;
  try { st = statFile(sourcePath(dir), "Authoritative archive", MAX_SOURCE_BYTES); }
  catch (error) {
    if (error.code === "ENOENT") {
      throw Error("Authoritative archive missing; restore verified backup");
    }
    throw error;
  }
  return equalSignature(st, catalog.sourceSignature);
}
function assertCurrent(dir, catalog) {
  if (!sourceVersion(dir, catalog)) {
    throw Error("Physical archive source changed; rebuild while paused");
  }
}
function readBounded(file, expected) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size !== expected.bytes ||
        st.size > MAX_SOURCE_BYTES ||
        !equalSignature(st, statFile(file, "Physical archive segment", MAX_SOURCE_BYTES))) {
      throw Error("Physical archive segment metadata mismatch");
    }
    const raw = readFileSync(fd);
    if (raw.length !== expected.bytes || sha(raw) !== expected.sha256) {
      throw Error("Physical archive segment SHA-256 mismatch");
    }
    if (!equalSignature(fstatSync(fd), statFile(file, "Physical archive segment", MAX_SOURCE_BYTES))) {
      throw Error("Physical archive segment changed during read");
    }
    return raw;
  } finally { closeSync(fd); }
}
function segmentContents(dir, catalog, entry) {
  ensureRoot(dir);
  const raw = readBounded(join(rootPath(dir), entry.file), entry);
  let segment;
  try { segment = JSON.parse(raw.toString("utf8")); }
  catch { throw Error("Physical archive segment JSON corrupt"); }
  const { digest, ...body } = segment ?? {};
  if (!segment || segment.number !== entry.number ||
      segment.start !== entry.start || segment.end !== entry.end ||
      segment.previous !== entry.previous || digest !== entry.digest ||
      sha(JSON.stringify(body)) !== digest ||
      !Array.isArray(segment.events) ||
      segment.events.length !== entry.end - entry.start + 1 ||
      !HASH.test(segment.replayAnchor?.digest || "") ||
      !Number.isSafeInteger(segment.replayAnchor?.count) ||
      segment.replayAnchor.count < entry.end ||
      sha(JSON.stringify([
        catalog.identity,
        segment.checkpoint?.line,
        segment.checkpoint?.quarantined,
      ])) !== segment.checkpoint?.stateHash) {
    throw Error("Physical archive segment proof mismatch");
  }
  for (const [offset, event] of segment.events.entries()) {
    if (!event || event.seq !== entry.start + offset ||
        typeof event.id !== "string" || event.id.length > 128 ||
        typeof event.kind !== "string" ||
        !Number.isSafeInteger(event.at) ||
        !Number.isSafeInteger(event.magnitude)) {
      throw Error("Physical archive segment event sequence mismatch");
    }
  }
  return segment;
}
function directoryFsync(directory) {
  let fd;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } catch (e) {
    if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF",
          "EISDIR", "EPERM", "EACCES"].includes(e.code)) throw e;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function writeOnce(dir, entry, raw) {
  const root = rootPath(dir);
  const file = join(root, entry.file);
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw Error("Existing physical segment path is not a regular file");
    }
    if (!readBounded(file, entry).equals(raw)) {
      throw Error("Existing immutable physical segment differs from source");
    }
    return false;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const temp = join(root, "." + randomUUID() + ".tmp");
  try {
    writeFileSync(temp, raw, { flag: "wx", mode: 0o600 });
    const fd = openSync(temp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    // Atomic exclusive hard-link commit. Existing segment paths are never
    // replaced, even when another process bypasses the operator lock.
    linkSync(temp, file);
    directoryFsync(root);
    if (!readBounded(file, entry).equals(raw)) {
      throw Error("Committed physical segment differs from expected bytes");
    }
    return true;
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

export function physicalArchiveStatus(dir) {
  const catalog = loadCatalog(dir);
  if (!catalog) return {
    present: false, rebuildable: true, readOnly: true,
    fullHistoryVerified: false,
  };
  const fresh = sourceVersion(dir, catalog);
  return {
    present: true, stale: !fresh, rebuildable: true, readOnly: true,
    identity: catalog.identity, archiveHead: catalog.archiveHead,
    archiveCount: catalog.archiveCount, segmentFiles: catalog.entries.length,
    rootDigest: catalog.digest, sourceHistoryRetained: true,
    verification: "catalog-and-source-metadata-only",
    fullHistoryVerified: false,
  };
}

export function materializePhysicalArchive(dir, acknowledgement) {
  if (acknowledgement !== ACK) {
    throw Error("Explicit " + ACK + " acknowledgement required");
  }
  return withExclusive(dir, () => {
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before building physical archive");
    }
    const history = readJournal(dir);
    const archive = readJournalArchive(dir);
    if (!archive.segments.length) {
      throw Error("There is no archived journal history to materialize");
    }
    if (history.length < archive.events.length) {
      throw Error("Archive source exceeds full logical journal");
    }
    // Always validate the optional prior catalog before changing it.
    loadCatalog(dir);
    const before = statFile(sourcePath(dir), "Authoritative archive", MAX_SOURCE_BYTES);
    const rawSource = readFileSync(sourcePath(dir));
    if (!equalSignature(statFile(sourcePath(dir),
      "Authoritative archive", MAX_SOURCE_BYTES), signature(before))) {
      throw Error("Archive changed during physical segment build");
    }
    ensureRoot(dir, true);
    const entries = [];
    let written = 0;
    let reused = 0;
    for (const segment of archive.segments) {
      const raw = Buffer.from(JSON.stringify(segment) + "\n", "utf8");
      if (raw.length > MAX_SOURCE_BYTES) {
        throw Error("Archive segment exceeds physical byte limit");
      }
      const entry = {
        number: segment.number, start: segment.start, end: segment.end,
        previous: segment.previous, digest: segment.digest,
        file: segmentName(segment), bytes: raw.length, sha256: sha(raw),
      };
      if (writeOnce(dir, entry, raw)) written++; else reused++;
      entries.push(entry);
    }
    if (!equalSignature(statFile(sourcePath(dir),
      "Authoritative archive", MAX_SOURCE_BYTES), signature(before))) {
      throw Error("Authoritative archive changed before catalog commit");
    }
    const body = {
      schema: 1, identity: readIdentity(dir).id,
      sourceDigest: sha(rawSource), sourceSignature: signature(before),
      archiveHead: archive.head, archiveCount: archive.events.length,
      entries,
    };
    const catalog = { ...body, digest: sha(JSON.stringify(body)) };
    if (Buffer.byteLength(JSON.stringify(catalog, null, 2) + "\n") >
        MAX_CATALOG_BYTES) {
      throw Error("Physical archive catalog exceeds byte budget");
    }
    writeAtomicJSON(catalogPath(dir), catalog);
    const report = verifyPhysicalArchive(dir);
    if (!report.verified) throw Error("Post-commit archive verification failed");
    return { built: true, filesWritten: written, filesReused: reused,
      segments: entries.length, archiveCount: catalog.archiveCount,
      rootDigest: catalog.digest, fullHistoryVerifiedBeforeCommit: true,
      noAuthoritativeFilesReplaced: true };
  });
}

export function readPhysicalArchivedRange(dir, startSequence, limit = 50) {
  if (!Number.isSafeInteger(startSequence) || startSequence < 1 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RANGE ||
      !Number.isSafeInteger(startSequence + limit - 1)) {
    throw Error("Physical range requires positive sequence and 1–200 limit");
  }
  const catalog = loadCatalog(dir);
  if (!catalog) throw Error("Physical archive catalog missing; build while paused");
  const endSequence = startSequence + limit - 1;
  if (endSequence > catalog.archiveCount) {
    throw Error("Physical archived range exceeds archived history");
  }
  assertCurrent(dir, catalog);
  const selected = [];
  const touched = [];
  for (const entry of catalog.entries) {
    if (entry.end < startSequence || entry.start > endSequence) continue;
    const segment = segmentContents(dir, catalog, entry);
    touched.push(entry.number);
    for (const event of segment.events) {
      if (event.seq >= startSequence && event.seq <= endSequence) {
        selected.push(event);
      }
    }
  }
  if (selected.length !== limit || selected[0].seq !== startSequence ||
      selected.at(-1).seq !== endSequence) {
    throw Error("Physical archive range continuity mismatch");
  }
  assertCurrent(dir, catalog);
  if (loadCatalog(dir)?.digest !== catalog.digest) {
    throw Error("Physical archive catalog changed during read");
  }
  return {
    events: selected, count: limit, startSequence, endSequence,
    touchedSegments: touched, physicallySegmented: true,
    sourceHistoryRetained: true, fullHistoryVerified: false,
    sourceArchiveFullyRead: false, typedReplayVerified: false,
    verification: "catalog-root-source-metadata-and-selected-file-digests",
    rootDigest: catalog.digest,
  };
}

export function verifyPhysicalArchive(dir) {
  const catalog = loadCatalog(dir);
  if (!catalog) throw Error("Physical archive catalog missing; build while paused");
  assertCurrent(dir, catalog);
  const history = readJournal(dir);
  const archived = readJournalArchive(dir);
  const rawSource = readFileSync(sourcePath(dir));
  if (sha(rawSource) !== catalog.sourceDigest ||
      archived.head !== catalog.archiveHead ||
      archived.events.length !== catalog.archiveCount ||
      catalog.entries.length !== archived.segments.length) {
    throw Error("Physical archive does not match original source");
  }
  for (const [index, entry] of catalog.entries.entries()) {
    const actual = segmentContents(dir, catalog, entry);
    if (JSON.stringify(actual) !== JSON.stringify(archived.segments[index])) {
      throw Error("Physical archive segment differs from authoritative source");
    }
  }
  const replay = inspectJournalCheckpoints(dir);
  if (!replay.verified || replay.events !== history.length) {
    throw Error("Original typed replay does not match physical archive");
  }
  assertCurrent(dir, catalog);
  return {
    verified: true, fullHistoryVerified: true, typedReplayVerified: true,
    sourceHistoryRetained: true, segments: catalog.entries.length,
    archivedEvents: catalog.archiveCount,
    logicalEvents: history.length, rootDigest: catalog.digest,
  };
}
