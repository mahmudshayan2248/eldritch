// Offline snapshot integrity verification; never restores over live state.
// Hashes detect damage/partial copies, not attacks by someone who can rewrite
// both the files and the manifest. Keep backups private and separately secured.
import {
  existsSync, lstatSync, readdirSync, readFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { writeAtomicJSON, readJsonFile, readIdentity, readJournal, readRhythms } from "./store.mjs";
import { inspectJournalCheckpoints } from "./journal-checkpoints.mjs";
import { inspectOrganismCheckpoint } from "./organism-checkpoint.mjs";
import { readMeshHealthHistory } from "./mesh-health-history.mjs";

const ROOT_FILES = new Set([
  "identity.json", "chronicle.jsonl", "chronicle-archive.json", "organism-checkpoint.json", "rhythms.json",
  "approved-sources.json", "behavior-rules.json", "behavior-tasks.json",
  "evolution-control.json", "mesh-state.json", "intelligence-state.json",
  "resilience-state.json", "operational-metrics.json",
  "event-outbox.json",
  "event-subscriptions.json",
  "memory-index.json", "mesh-health-history.json",
]);
const MAX_FILES = 10_016;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const OBSERVATION = /^[a-f0-9]{64}\.json$/;
const sha = data => createHash("sha256").update(data).digest("hex");

function isFile(path) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink()) throw Error("Backup must not contain symlinks");
  return st;
}

function scannedFiles(base) {
  const root = resolve(base);
  const entries = [];
  for (const name of readdirSync(root)) {
    if (name === "manifest.json") continue;
    const absolute = join(root, name);
    if (ROOT_FILES.has(name)) {
      isFile(absolute);
      entries.push(name);
      continue;
    }
    if (name !== "memory") throw Error("Unexpected file in backup: " + name);
    if (!lstatSync(absolute).isDirectory() || lstatSync(absolute).isSymbolicLink()) {
      throw Error("Backup memory directory is invalid");
    }
    const children = readdirSync(absolute);
    if (children.length !== 1 || children[0] !== "observations") {
      throw Error("Unexpected memory content in backup");
    }
    const inner = join(absolute, "observations");
    if (!lstatSync(inner).isDirectory() || lstatSync(inner).isSymbolicLink()) {
      throw Error("Invalid observations directory");
    }
    for (const file of readdirSync(inner)) {
      if (!OBSERVATION.test(file)) throw Error("Invalid observation filename");
      isFile(join(inner, file));
      entries.push("memory/observations/" + file);
    }
  }
  if (entries.length > MAX_FILES) throw Error("Backup file-count capacity exceeded");
  return entries.sort();
}

function contents(directory) {
  let totalBytes = 0;
  return scannedFiles(directory).map(path => {
    const buffer = readFileSync(join(directory, path));
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_BYTES) throw Error("Backup byte budget exceeded");
    return { path, bytes: buffer.length, sha256: sha(buffer) };
  });
}

function checksum(entries) {
  return sha(JSON.stringify(entries));
}

export function createManifest(destination) {
  const files = contents(destination);
  if (!files.some(f => f.path === "identity.json") ||
      !files.some(f => f.path === "chronicle.jsonl") ||
      !files.some(f => f.path === "rhythms.json")) {
    throw Error("Snapshot lacks core replay files");
  }
  const manifest = {
    schema: 1, createdAt: Date.now(), files,
    rootHash: checksum(files),
  };
  writeAtomicJSON(join(destination, "manifest.json"), manifest);
  return {
    verifiedFiles: files.length,
    bytes: files.reduce((sum, f) => sum + f.bytes, 0),
    rootHash: manifest.rootHash,
  };
}

export function verifySnapshot(destination) {
  const root = resolve(destination);
  const file = join(root, "manifest.json");
  if (!existsSync(file)) throw Error("Snapshot integrity manifest is missing");
  isFile(file);
  const manifest = readJsonFile(file, "Snapshot manifest");
  if (manifest?.schema !== 1 ||
      !Array.isArray(manifest.files) ||
      manifest.files.length > MAX_FILES ||
      !HASH.test(manifest.rootHash || "") ||
      manifest.rootHash !== checksum(manifest.files)) {
    throw Error("Snapshot manifest integrity mismatch");
  }
  const actual = contents(root);
  if (JSON.stringify(actual) !== JSON.stringify(manifest.files)) {
    throw Error("Snapshot files changed or failed SHA-256 integrity check");
  }
  // Parse the essential journal and identity structures in place, read only.
  const identity = readIdentity(root);
  const events = readJournal(root);
  const checkpoint = inspectJournalCheckpoints(root);
  if (!checkpoint.verified || checkpoint.events !== events.length) {
    throw Error("Backup journal checkpoint does not match replay");
  }
  const hydrated = inspectOrganismCheckpoint(root, { verifyFullReplay: true });
  if (hydrated.present && !hydrated.fullReplayEquivalent) {
    throw Error("Backup typed state does not match original journal");
  }
  readRhythms(root);
  // Optional operational telemetry is verified when included in a snapshot.
  readMeshHealthHistory(root);
  return {
    valid: true, identity: identity.id,
    events: events.length,
    verifiedFiles: actual.length,
    bytes: actual.reduce((sum, item) => sum + item.bytes, 0),
    rootHash: manifest.rootHash,
  };
}
