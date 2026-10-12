// Optional worker-local completion persistence. Never stores credentials.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { validateWork, verifyResult } from "./mesh-work.mjs";

function file(dir) {
  if (!isAbsolute(dir)) throw Error("Worker data path must be absolute");
  return join(dir, "completion-outbox.json");
}

export function readCompletion(dir, config) {
  const path = file(dir);
  if (!existsSync(path)) return null;
  if (statSync(path).size > 32 * 1024) throw Error("Worker outbox exceeds byte limit");
  const state = readJsonFile(path, "Worker completion outbox");
  if (state.schema !== 1 || state.workerId !== config.workerId || state.url !== config.url) {
    throw Error("Worker outbox identity/coordinator mismatch");
  }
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
    writeAtomicJSON(file(dir), { schema: 1, workerId: config.workerId, url: config.url, pending });
  });
}

export function acknowledgeCompletion(dir, config, pending) {
  return withExclusive(dir, () => {
    const previous = readCompletion(dir, config);
    if (previous && JSON.stringify(previous) !== JSON.stringify(pending)) {
      throw Error("Worker completion changed before acknowledgement");
    }
    writeAtomicJSON(file(dir), { schema: 1, workerId: config.workerId, url: config.url, pending: null });
  });
}
