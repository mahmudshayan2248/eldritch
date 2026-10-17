// Phase 9: optional private local evidence ledger for an explicitly run canary.
// It records only schema-validated aggregate probe results, never bearer
// tokens or HTTP response bodies. Integrity hashes are NOT signatures.
import {
  existsSync, mkdirSync, lstatSync, realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  readJsonFile, writeAtomicJSON, withExclusive,
} from "./store.mjs";

const MAX = 96;
// 96 eight-check records normally require less than 150 KiB. Reject
// unexpectedly large/special files before parsing to avoid memory pressure.
const MAX_LEDGER_BYTES = 256 * 1024;
const FILE = "canary-evidence.json";
const HASH = /^[a-f0-9]{64}$/;
const BASE_CHECKS = [
  "public-health", "anonymous-admin-rejected",
  "authenticated-admin-status", "authenticated-readiness",
  "durable-identity", "read-only-mesh",
];
const WORKER_CHECKS = [...BASE_CHECKS, "worker-auth-check", "worker-not-admin"];
const EXPECTED_HTTP_STATUS = new Map([
  ...WORKER_CHECKS.map(name => [name, 200]),
  ["anonymous-admin-rejected", 401],
  ["worker-not-admin", 401],
]);
const digest = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");

function rejectWebRoot(directory) {
  const parts = directory.split(/[\\/]+/).map(x => x.toLowerCase());
  if (parts.some(x => ["public_html", "wwwroot", "htdocs", "public"].includes(x))) {
    throw Error("Canary evidence must be outside public web roots");
  }
}

function root(directory) {
  if (typeof directory !== "string" || directory.length < 2) {
    throw Error("Explicit canary evidence directory required");
  }
  const absolute = resolve(directory);
  rejectWebRoot(absolute);
  // Lexical checks alone miss an ancestor symlink pointing into
  // public_html. Re-evaluate the actual target whenever it exists.
  if (existsSync(absolute)) {
    rejectWebRoot(realpathSync(absolute));
  }
  return absolute;
}

function reportSummary(report) {
  if (!report || report.schema !== 1 || report.phase !== 9 ||
      typeof report.targetHost !== "string" || report.targetHost.length > 253 ||
      !Number.isSafeInteger(report.measuredAt) ||
      !Number.isSafeInteger(report.remoteRequests) ||
      report.remoteRequests < 6 || report.remoteRequests > 8 ||
      report.remoteMutations !== 0 ||
      typeof report.passed !== "boolean" ||
      typeof report.mockedTransport !== "boolean" ||
      !Array.isArray(report.checks) ||
      ![6,8].includes(report.checks.length)) {
    throw Error("Invalid canary report for evidence storage");
  }
  const expected = report.checks.length === 8;
  const roster = expected ? WORKER_CHECKS : BASE_CHECKS;
  if (report.checks.some((item, i) => item?.name !== roster[i])) {
    throw Error("Canary report is missing a required check or has reordered checks");
  }
  if (!["https", "loopback", "explicit-loopback-http-test"].includes(report.transport) ||
      !/^[a-z0-9.-]{4,253}$/.test(report.targetHost) ||
      report.remoteRequests !== roster.length ||
      Boolean(report.workerAuthorizationTested) !== expected ||
      report.passed !== (expected && report.checks.every(x => x.passed))) {
    throw Error("Canary report does not satisfy its own gate");
  }
  // Persist only strictly selected, bounded scalar fields. Never trust
  // a report object's extra keys, strings or potentially sensitive data.
  return {
    version: 1, measuredAt: report.measuredAt,
    targetHost: report.targetHost,
    transport: report.transport === "https" ? "https" : "loopback",
    mockedTransport: report.mockedTransport,
    passed: report.passed, remoteRequests: report.remoteRequests,
    checks: report.checks.map(item => {
      if (typeof item.passed !== "boolean" ||
          !Number.isSafeInteger(item.elapsedMs) ||
          item.elapsedMs < 0 || item.elapsedMs > 120_000 ||
          !(item.httpStatus === null ||
            (Number.isSafeInteger(item.httpStatus) &&
             item.httpStatus >= 100 && item.httpStatus <= 599)) ||
          (item.passed && item.httpStatus !== EXPECTED_HTTP_STATUS.get(item.name))) {
        throw Error("Invalid canary measurement or contradictory HTTP status");
      }
      return {
        name: item.name,
        passed: item.passed,
        httpStatus: item.httpStatus,
        elapsedMs: item.elapsedMs,
      };
    }),
  };
}

function readLedger(directory) {
  const file = join(root(directory), FILE);
  let st;
  try { st = lstatSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return { schema: 1, entries: [] };
    throw error;
  }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_LEDGER_BYTES) {
    throw Error("Canary evidence ledger must be a bounded regular file");
  }
  const doc = readJsonFile(file, "Canary evidence ledger");
  if (doc?.schema !== 1 || !Array.isArray(doc.entries) ||
      doc.entries.length > MAX) {
    throw Error("Canary evidence ledger invalid or full");
  }
  let parent = "0".repeat(64);
  for (const [i, entry] of doc.entries.entries()) {
    const { hash, ...body } = entry;
    if (entry.number !== i + 1 || entry.previous !== parent ||
        !HASH.test(hash ?? "") ||
        hash !== digest(body)) {
      throw Error("Canary evidence chain integrity mismatch");
    }
    const reconstructed = reportSummary({
      ...entry.report,
      schema: 1, phase: 9, remoteMutations: 0,
      workerAuthorizationTested: entry.report?.checks?.length === 8,
    });
    if (JSON.stringify(reconstructed) !== JSON.stringify(entry.report)) {
      throw Error("Stored canary evidence is not canonical");
    }
    parent = hash;
  }
  return doc;
}

export function verifyCanaryEvidence(directory) {
  const doc = readLedger(directory);
  return {
    valid: true, entries: doc.entries.length,
    latest: doc.entries.length ? {
      passed: doc.entries.at(-1).report.passed,
      targetHost: doc.entries.at(-1).report.targetHost,
      measuredAt: doc.entries.at(-1).report.measuredAt,
      mockedTransport: doc.entries.at(-1).report.mockedTransport,
    } : null,
    chainHead: doc.entries.at(-1)?.hash ?? "0".repeat(64),
    signed: false,
  };
}

export function recordCanaryEvidence(directory, report) {
  const safe = reportSummary(report);
  const target = root(directory);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  // Validate again after mkdir: an ancestor symlink might have escaped
  // the pre-creation lexical check.
  root(target);
  const stat = lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw Error("Canary evidence root must not be a symlink");
  }
  return withExclusive(target, () => {
    const doc = readLedger(target);
    if (doc.entries.length >= MAX) {
      throw Error("Canary evidence capacity reached; archive before new probes");
    }
    const previous = doc.entries.at(-1)?.hash ?? "0".repeat(64);
    const body = {
      number: doc.entries.length + 1,
      at: Date.now(),
      report: safe, previous,
    };
    const entry = { ...body, hash: digest(body) };
    doc.entries.push(entry);
    writeAtomicJSON(join(target, FILE), doc);
    return {
      recorded: true, number: entry.number, passed: safe.passed,
      chainHead: entry.hash, signed: false,
    };
  });
}
