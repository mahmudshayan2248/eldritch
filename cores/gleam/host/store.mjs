// Node I/O adapter. All behavior decisions remain in typed Gleam.
import {
  mkdirSync, existsSync, readFileSync, writeFileSync, renameSync,
  openSync, closeSync, writeSync, fsyncSync, unlinkSync, statSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, join, dirname } from "node:path";
import os from "node:os";

const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;

export function dataDirectory() {
  return resolve(process.env.ELDRITCH_NATIVE_DATA || ".eldritch-native");
}

function parse(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(label + " is corrupt; restore from a backup"); }
}

function atomicJSON(file, object) {
  const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(object, null, 2) + "\n",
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

export function initialize(directory = dataDirectory()) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const identityFile = join(directory, "identity.json");
  const journalFile = join(directory, "chronicle.jsonl");
  const scheduleFile = join(directory, "rhythms.json");
  if (!existsSync(identityFile)) {
    atomicJSON(identityFile, { id: "eldritch-" + randomUUID(), createdAt: Date.now(), schema: 1 });
  }
  if (!existsSync(journalFile)) {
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

export function readJournal(directory = dataDirectory()) {
  const file = join(directory, "chronicle.jsonl");
  if (statSync(file).size > MAX_JOURNAL_BYTES) {
    throw new Error("Journal capacity exceeded; archive before continuing");
  }
  const source = readFileSync(file, "utf8");
  if (source && !source.endsWith("\n")) {
    throw new Error("Incomplete final journal record; recovery is required");
  }
  const lines = source.split("\n").filter(Boolean);
  if (lines.length > 100_000) throw new Error("Event count limit exceeded");
  return lines.map((line, index) => {
    const value = parse(line, "Journal record " + (index + 1));
    if (value.seq !== index + 1 || typeof value.kind !== "string" ||
        !Number.isSafeInteger(value.magnitude) || !Number.isSafeInteger(value.at)) {
      throw new Error("Invalid journal record at position " + (index + 1));
    }
    return value;
  });
}

export function appendJournal(directory, record) {
  const file = join(directory, "chronicle.jsonl");
  const line = JSON.stringify(record) + "\n";
  if (statSync(file).size + Buffer.byteLength(line, "utf8") > MAX_JOURNAL_BYTES) {
    throw new Error("Journal capacity exceeded");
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
