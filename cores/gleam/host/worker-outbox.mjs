// Optional worker-local completion persistence. Never stores credentials.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { validateWork, verifyResult } from "./mesh-work.mjs";
import { createHash } from "node:crypto";
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function history(dir) {
  if (!existsSync(file(dir))) return [];
  const records = readJsonFile(file(dir), "Worker completion outbox").resolutions ?? [];
  if (!Array.isArray(records) || records.length > 64) throw Error("Invalid worker resolution history");
  let previous = "0".repeat(64);
  for (const record of records) {
    const { hash, ...body } = record;
    if (body.previous !== previous || digest(body) !== hash ||
        !["accepted", "stale"].includes(body.status)) throw Error("Worker resolution integrity mismatch");
    previous = hash;
  }
  return records;
}

function file(dir) {
  if (!isAbsolute(dir)) throw Error("Worker data path must be absolute");
  return join(dir, "completion-outbox.json");
}

export function readCompletion(dir, config) {
  const path = file(dir);
  if (!existsSync(path)) return null;
  if (statSync(path).size > 128 * 1024) throw Error("Worker outbox exceeds byte limit");
  const state = readJsonFile(path, "Worker completion outbox");
  if (state.schema !== 1 || state.workerId !== config.workerId || state.url !== config.url) {
    throw Error("Worker outbox identity/coordinator mismatch");
  }
  history(dir);
  if (state.pending === null) return null;
  const pending = state.pending;
  if (!pending || typeof pending.job?.id !== "string" ||
      typeof pending.job?.leaseId !== "string" ||
      !Number.isSafeInteger(pending.job?.fence) || pending.job.fence < 1) {
    throw Error("Invalid worker outbox receipt");
  }
  verifyResult(validateWork(pending.job.spec), pending.result);
  return pending;
}

export function saveCompletion(dir, config, pending) {
  file(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return withExclusive(dir, () => {
    const previous = readCompletion(dir, config);
    if (previous && JSON.stringify(previous) !== JSON.stringify(pending)) {
      throw Error("Unacknowledged completion prevents new worker work");
    }
    writeAtomicJSON(file(dir), { schema: 1, workerId: config.workerId, url: config.url, pending, resolutions: history(dir) });
  });
}

export function acknowledgeCompletion(dir, config, pending) {
  return withExclusive(dir, () => {
    const previous = readCompletion(dir, config);
    if (previous && JSON.stringify(previous) !== JSON.stringify(pending)) {
      throw Error("Worker completion changed before acknowledgement");
    }
    writeAtomicJSON(file(dir), { schema: 1, workerId: config.workerId, url: config.url, pending: null, resolutions: history(dir) });
  });
}

export function resolveCompletion(dir, config, pending, evidence) {
  return withExclusive(dir, () => {
    const current = readCompletion(dir, config);
    if (!current || JSON.stringify(current) !== JSON.stringify(pending)) throw Error("Worker receipt changed during resolution");
    if (!evidence || evidence.jobId !== pending.job.id || evidence.fence !== pending.job.fence ||
        !Number.isSafeInteger(evidence.currentFence) || evidence.currentFence < evidence.fence ||
        !["accepted", "stale"].includes(evidence.status)) throw Error("Receipt is not safely resolvable");
    const records = history(dir);
    if (records.length >= 64) throw Error("Worker resolution history full");
    const body = { jobId: pending.job.id, fence: pending.job.fence,
      status: evidence.status, currentFence: evidence.currentFence, pendingHash: digest(pending),
      previous: records.at(-1)?.hash ?? "0".repeat(64) };
    writeAtomicJSON(file(dir), { schema: 1, workerId: config.workerId, url: config.url,
      pending: null, resolutions: [...records, { ...body, hash: digest(body) }] });
  });
}
