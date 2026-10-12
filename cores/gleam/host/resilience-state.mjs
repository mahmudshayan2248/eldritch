// Phase 7: persistent, fail-closed operator safety interlock.
// Mode changes are protected by the single-host filesystem lock and
// audit-chained. The interlock is NOT cross-host consensus.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive, readIdentity } from "./store.mjs";

const STATES = new Set(["running", "paused", "emergency"]);
const ACKNOWLEDGEMENTS = Object.freeze({
  paused: "PAUSE_ELDRITCH",
  emergency: "EMERGENCY_STOP_ELDRITCH",
  running: "RESUME_ELDRITCH",
});
const MAX_AUDIT = 128;
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const filepath = (directory) => join(directory, "resilience-state.json");

function fresh() {
  return {
    schema: 1,
    mode: "running",
    revision: 0,
    changedAt: null,
    reason: "genesis-default",
    audit: [],
  };
}

function checkAudit(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_AUDIT) {
    throw new Error("Resilience audit invalid or full");
  }
  let previous = "0".repeat(64);
  for (let i = 0; i < entries.length; i++) {
    const { digest, ...body } = entries[i];
    if (body.number !== i + 1 || body.previous !== previous ||
        digest !== sha(body)) {
      throw new Error("Resilience audit chain integrity mismatch");
    }
    previous = digest;
  }
}

function validate(doc) {
  if (!doc || doc.schema !== 1 || !STATES.has(doc.mode) ||
      !Number.isSafeInteger(doc.revision) || doc.revision < 0 ||
      typeof doc.reason !== "string" || doc.reason.length > 128 ||
      (doc.changedAt !== null &&
        (!Number.isSafeInteger(doc.changedAt) || doc.changedAt < 0))) {
    throw new Error("Resilience state corrupt or unsupported");
  }
  checkAudit(doc.audit);
  const archives = doc.auditArchives ?? [];
  if (!Array.isArray(archives) || archives.length > 16) throw Error("Invalid resilience archives");
  let previous = "0".repeat(64);
  let archived = 0;
  for (const [index, archive] of archives.entries()) {
    const { digest, ...body } = archive;
    if (body.number !== index + 1 || body.previous !== previous || sha(body) !== digest ||
        !STATES.has(body.mode) || body.mode === "running" ||
        body.revision !== archived + body.entries?.length) {
      throw Error("Resilience archive integrity mismatch");
    }
    checkAudit(body.entries);
    if (body.entries.length && body.entries.at(-1).to !== body.mode) {
      throw Error("Resilience archived mode mismatch");
    }
    archived += body.entries.length;
    previous = digest;
  }
  if ((doc.archiveHead ?? "0".repeat(64)) !== previous) throw Error("Resilience archive anchor mismatch");
  if (doc.audit.length + archived !== doc.revision) {
    throw new Error("Resilience revision/audit mismatch");
  }
  if (doc.audit.length > 0 && doc.audit.at(-1).to !== doc.mode) {
    throw new Error("Resilience transition history mismatch");
  }
  if (!doc.audit.length && archives.length && archives.at(-1).mode !== doc.mode) {
    throw Error("Resilience archived transition mismatch");
  }
  return doc;
}

export function readInterlock(directory = dataDirectory()) {
  const file = filepath(directory);
  if (existsSync(file)) return validate(readJsonFile(file, "Resilience state"));
  const identityFile = join(directory, "identity.json");
  if (existsSync(identityFile) && readIdentity(directory).resilienceRequired === true) {
    throw new Error("Required safety interlock missing; restore from a verified backup");
  }
  return fresh();
}

export function interlockStatus(directory = dataDirectory()) {
  const state = readInterlock(directory);
  return {
    mode: state.mode,
    workAllowed: state.mode === "running",
    revision: state.revision,
    changedAt: state.changedAt,
    reason: state.reason,
    auditCount: state.audit.length,
    failClosed: true,
  };
}

export function assertRunning(directory = dataDirectory(), activity = "autonomous-work") {
  const state = readInterlock(directory);
  if (state.mode !== "running") {
    throw new Error("ELDRITCH " + state.mode + ": " + activity + " is blocked");
  }
  return true;
}

export function changeInterlock(
  directory = dataDirectory(),
  target, acknowledgement, reason = "operator-request", now = Date.now(),
) {
  if (!STATES.has(target)) throw new Error("Unsupported resilience mode");
  if (acknowledgement !== ACKNOWLEDGEMENTS[target]) {
    throw new Error("Explicit confirmation required: " + ACKNOWLEDGEMENTS[target]);
  }
  if (typeof reason !== "string" || reason.length > 128 || !reason.trim()) {
    throw new Error("A bounded reason is required");
  }
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid change timestamp");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return withExclusive(directory, () => {
    const state = readInterlock(directory);
    if (state.mode === target) {
      return { ...interlockStatus(directory), unchanged: true };
    }
    // Reserve the last audit slot for an emergency stop. A full audit
    // can block routine pause/resume, but must not consume the final
    // emergency-stop opportunity while the system is running.
    const limit = target === "emergency" ? MAX_AUDIT : MAX_AUDIT - 1;
    if (state.audit.length >= limit) {
      throw new Error("Safety audit capacity reserved for emergency stop; archive before other changes");
    }
    const from = state.mode;
    const previous = state.audit.at(-1)?.digest ?? "0".repeat(64);
    const entry = {
      number: state.audit.length + 1,
      from, to: target, at: now, reason, previous,
    };
    state.audit.push({ ...entry, digest: sha(entry) });
    state.mode = target;
    state.revision++;
    state.changedAt = now;
    state.reason = reason;
    validate(state);
    writeAtomicJSON(filepath(directory), state);
    return { ...interlockStatus(directory), unchanged: false };
  });
}

export function interlockAudit(directory = dataDirectory()) {
  return readInterlock(directory).audit.slice(-50);
}

export function archiveResilienceAudit(directory = dataDirectory(), acknowledgement, now = Date.now()) {
  if (acknowledgement !== "ARCHIVE_RESILIENCE_AUDIT") throw Error("Explicit ARCHIVE_RESILIENCE_AUDIT required");
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid archive timestamp");
  return withExclusive(directory, () => {
    const state = readInterlock(directory);
    if (state.mode === "running") throw Error("Stop ELDRITCH before resilience archival");
    const archives = state.auditArchives ?? [];
    if (archives.length >= 16) throw Error("Resilience archive capacity reached");
    if (!state.audit.length) return { archived: 0, revision: state.revision };
    const body = { number: archives.length + 1, at: now, mode: state.mode,
      revision: state.revision, previous: state.archiveHead ?? "0".repeat(64), entries: state.audit };
    const archive = { ...body, digest: sha(body) };
    const next = { ...state, audit: [], auditArchives: [...archives, archive], archiveHead: archive.digest };
    validate(next);
    writeAtomicJSON(filepath(directory), next);
    return { archived: body.entries.length, revision: state.revision, mode: state.mode, digest: archive.digest };
  });
}

export function resilienceArchives(directory = dataDirectory()) {
  const state = readInterlock(directory);
  return { verified: true, revision: state.revision, mode: state.mode,
    archives: (state.auditArchives ?? []).map(({ number, at, mode, revision, digest, entries }) =>
      ({ number, at, mode, revision, digest, entries: entries.length })) };
}
