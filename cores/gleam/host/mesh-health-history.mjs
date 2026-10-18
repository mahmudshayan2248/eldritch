// Phase 14: explicitly recorded, bounded, identity-bound health snapshots.
// No timer, network calls, or implicit initialization. Full history validates
// before append or inspection; this is operational telemetry, not mesh authority.
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  dataDirectory, readIdentity, readJsonFile, writeAtomicJSON, withExclusive,
} from "./store.mjs";
import { inspectMeshHealth } from "./mesh-health.mjs";

const FILE = "mesh-health-history.json";
const MAX_ENTRIES = 64;
const MAX_BYTES = 256 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const sha = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const pathFor = dir => join(dir, FILE);
const base = identity => ({ schema: 1, identity, entries: [] });

export function readMeshHealthHistory(directory = dataDirectory()) {
  const identity = readIdentity(directory).id;
  const path = pathFor(directory);
  let stat;
  try { stat = lstatSync(path); }
  catch (error) {
    if (error.code === "ENOENT") return { ...base(identity), present: false };
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
    throw Error("Mesh health history must be a bounded regular file");
  }
  const doc = readJsonFile(path, "Mesh health history");
  if (!doc || doc.schema !== 1 || doc.identity !== identity ||
      !Array.isArray(doc.entries) || doc.entries.length > MAX_ENTRIES) {
    throw Error("Mesh health history schema or identity mismatch");
  }
  let previous = "0".repeat(64);
  let lastAt = -1;
  for (const [index, entry] of doc.entries.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw Error("Mesh health history entry invalid");
    }
    const { hash, ...body } = entry;
    if (body.number !== index + 1 || body.previous !== previous ||
        !Number.isSafeInteger(body.at) || body.at <= lastAt ||
        !["healthy", "degraded", "critical", "stopped"].includes(body.condition) ||
        !["running", "paused", "emergency"].includes(body.interlock) ||
        !Number.isSafeInteger(body.registered) || body.registered < 0 ||
        !Number.isSafeInteger(body.online) || body.online < 0 ||
        body.online > body.registered ||
        !Number.isSafeInteger(body.expiredLeases) || body.expiredLeases < 0 ||
        !Array.isArray(body.findings) || body.findings.length > 8 ||
        body.findings.some(row => typeof row !== "string" ||
          !/^[a-z-]{1,64}$/.test(row)) ||
        !HASH.test(hash || "") || sha(body) !== hash) {
      throw Error("Mesh health history integrity mismatch");
    }
    previous = hash;
    lastAt = body.at;
  }
  return { ...doc, present: true };
}

export function recordMeshHealth(directory = dataDirectory(),
  acknowledgement, now = Date.now()) {
  if (acknowledgement !== "RECORD_MESH_HEALTH") {
    throw Error("Explicit RECORD_MESH_HEALTH required");
  }
  if (!Number.isSafeInteger(now) || now < 0) {
    throw Error("Invalid health recording timestamp");
  }
  return withExclusive(directory, () => {
    const doc = readMeshHealthHistory(directory);
    if (doc.entries.length >= MAX_ENTRIES) {
      throw Error("Mesh health history capacity reached; export and review before extending");
    }
    if (doc.entries.length && now <= doc.entries.at(-1).at) {
      throw Error("Mesh health history clock not monotonic");
    }
    const status = inspectMeshHealth(directory, now);
    const body = {
      number: doc.entries.length + 1,
      at: now,
      condition: status.condition,
      interlock: status.interlock,
      registered: status.workerTotals.registered,
      online: status.workerTotals.online,
      expiredLeases: status.queue.expiredLeases,
      findings: status.findings.map(item => item.code),
      previous: doc.entries.at(-1)?.hash ?? "0".repeat(64),
    };
    const entry = { ...body, hash: sha(body) };
    writeAtomicJSON(pathFor(directory), {
      schema: 1, identity: doc.identity, entries: [...doc.entries, entry],
    });
    return { recorded: true, entry, total: body.number };
  });
}
