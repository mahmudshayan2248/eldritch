// Phase 8: deliberately separate-process persistence evidence.
// An application-level challenge is prepared before stopping/redeploying the
// app and verified by a new PID on the same private storage directory.
// This DOES NOT prove that Hostinger really restarted/redeployed the app;
// the operator must document that external action independently.
import { existsSync, mkdirSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  dataDirectory, readIdentity, readJournal, readJsonFile, writeAtomicJSON,
  withExclusive,
} from "./store.mjs";

const FILE = "deployment-persistence-proof.json";
const VERSION = 1;
const TTL_MS = 48 * 60 * 60 * 1000;
const HEX64 = /^[0-9a-f]{64}$/;
const checksum = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fileFor(directory) { return join(directory, FILE); }

function environment(now, pid) {
  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("Invalid process or timestamp for persistence check");
  }
  return { now, pid };
}

function readEvidence(directory) {
  const path = fileFor(directory);
  if (!existsSync(path)) return null;
  const record = readJsonFile(path, "Deployment persistence challenge");
  if (!record || record.schema !== VERSION ||
      !HEX64.test(record.challenge || "") ||
      !HEX64.test(record.binding || "") ||
      typeof record.identity !== "string" ||
      !Number.isSafeInteger(record.preparedAt) ||
      !Number.isSafeInteger(record.preparedPid) ||
      !Number.isSafeInteger(record.journalLength) ||
      !["prepared", "verified"].includes(record.status)) {
    throw new Error("Deployment persistence evidence is invalid");
  }
  const binding = checksum({
    schema: record.schema,
    challenge: record.challenge,
    identity: record.identity,
    journalLength: record.journalLength,
    preparedAt: record.preparedAt,
    preparedPid: record.preparedPid,
  });
  if (binding !== record.binding) {
    throw new Error("Deployment persistence challenge integrity mismatch");
  }
  if (record.status === "verified" &&
      (!Number.isSafeInteger(record.verifiedPid) ||
       !Number.isSafeInteger(record.verifiedAt) ||
       record.verifiedPid === record.preparedPid ||
       record.verifiedAt < record.preparedAt)) {
    throw new Error("Deployment persistence verification record is invalid");
  }
  return record;
}

export function persistenceStatus(directory = dataDirectory(), now = Date.now()) {
  const record = readEvidence(directory);
  if (!record) {
    return { status: "not-started", verified: false, crossProcess: false };
  }
  const expired = now > record.preparedAt + TTL_MS || now < record.preparedAt;
  return {
    status: expired ? "expired" : record.status,
    verified: record.status === "verified" && !expired,
    crossProcess: record.status === "verified" &&
      record.verifiedPid !== record.preparedPid,
    identity: record.identity,
    preparedAt: record.preparedAt,
    verifiedAt: record.verifiedAt ?? null,
    expiresAt: record.preparedAt + TTL_MS,
    important: "Process-ID difference and file survival are local evidence, NOT proof of provider redeployment.",
  };
}

export function preparePersistence(
  directory = dataDirectory(), {
    now = Date.now(), pid = process.pid,
  } = {},
) {
  environment(now, pid);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return withExclusive(directory, () => {
    const current = readEvidence(directory);
    if (current && current.status === "prepared" &&
        now <= current.preparedAt + TTL_MS) {
      throw new Error("An unverified challenge exists; verify it from a restarted process");
    }
    const identity = readIdentity(directory).id;
    const journalLength = readJournal(directory).length;
    const base = {
      schema: VERSION,
      challenge: randomBytes(32).toString("hex"),
      identity, journalLength,
      preparedAt: now, preparedPid: pid,
    };
    const record = {
      ...base,
      binding: checksum(base),
      status: "prepared",
    };
    writeAtomicJSON(fileFor(directory), record);
    return {
      status: "prepared",
      identity,
      journalLength,
      preparedAt: now,
      preparedPid: pid,
      instruction: "Stop/restart or redeploy the application, then verify from the new process with the SAME persistent data directory.",
    };
  });
}

export function verifyPersistence(
  directory = dataDirectory(), {
    now = Date.now(), pid = process.pid,
  } = {},
) {
  environment(now, pid);
  return withExclusive(directory, () => {
    const evidence = readEvidence(directory);
    if (!evidence) throw new Error("Run persistence prepare before verification");
    if (evidence.status !== "prepared") {
      return persistenceStatus(directory, now);
    }
    if (now < evidence.preparedAt || now > evidence.preparedAt + TTL_MS) {
      throw new Error("Persistence challenge expired; prepare a new challenge");
    }
    if (pid === evidence.preparedPid) {
      throw new Error("Persistence verification requires a distinct process ID");
    }
    if (readIdentity(directory).id !== evidence.identity) {
      throw new Error("Identity changed between persistence checks");
    }
    if (readJournal(directory).length < evidence.journalLength) {
      throw new Error("Event history decreased between persistence checks");
    }
    const updated = {
      ...evidence,
      status: "verified",
      verifiedAt: now,
      verifiedPid: pid,
      verifiedHost: hostname(),
    };
    writeAtomicJSON(fileFor(directory), updated);
    return persistenceStatus(directory, now);
  });
}
