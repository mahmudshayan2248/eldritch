// Read-only health diagnostics and explicit hosted-deployment preflight.
// Attestations are assertions supplied by the operator, not proof that
// Hostinger storage or networking was validated on the real server.
import {
  accessSync, constants, existsSync, statSync, statfsSync, lstatSync,
} from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDirectory, readIdentity, readJournal, readRhythms } from "./store.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import { memoryStats } from "./memory.mjs";
import { listSources } from "./perception.mjs";
import { meshStatus } from "./mesh-state.mjs";
import { labStatus } from "./evolution-control.mjs";
import { intelligenceStatus } from "./intelligence-control.mjs";
import { rules, tasks } from "./behavior-runtime.mjs";
import { metricsStatus } from "./operational-metrics.mjs";
import { persistenceStatus } from "./deployment-persistence.mjs";
import { verifyRelease } from "./release-manifest.mjs";
import { deliveryStatus } from "./event-delivery.mjs";
import { subscriptionStatus } from "./event-subscriptions.mjs";
import { memoryIndexStatus } from "./memory-index.mjs";
import { inspectJournalCheckpoints } from "./journal-checkpoints.mjs";
import { inspectOrganismCheckpoint } from "./organism-checkpoint.mjs";

const LOW_DISK = 100 * 1024 * 1024;
const HIGH_RSS = 512 * 1024 * 1024;
const MIN_NODE = 20;

function check(name, fn, { critical = true } = {}) {
  try {
    return { name, ok: true, severity: "info", value: fn() };
  } catch (error) {
    return {
      name, ok: false, severity: critical ? "critical" : "warning",
      errorCode: "CHECK_FAILED",
      note: String(error.message).slice(0, 120),
    };
  }
}

function disk(directory) {
  const storage = statfsSync(directory);
  const freeBytes = storage.bavail * storage.bsize;
  return { freeBytes, lowSpace: freeBytes < LOW_DISK };
}

export function doctor(directory = dataDirectory(), now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid diagnostic timestamp");
  const checks = [
    check("node-runtime", () => {
      const major = Number(process.versions.node.split(".")[0]);
      if (major < MIN_NODE) throw Error("Node 20+ required");
      return { major, supported: true };
    }),
    check("storage-path", () => {
      const dir = resolve(directory);
      const st = lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) throw Error("Storage root must be a real directory");
      accessSync(dir, constants.R_OK | constants.W_OK);
      return { readable: true, writable: true };
    }),
    check("identity-and-replay", () => {
      const identity = readIdentity(directory);
      const events = readJournal(directory);
      const rhythms = readRhythms(directory);
      return {
        identityPresent: Boolean(identity.id),
        eventCount: events.length,
        heartbeatNextDueMs: rhythms.heartbeat.nextDueMs,
      };
    }),
    check("journal-checkpoints", () => inspectJournalCheckpoints(directory)),
    check("typed-organism-checkpoint", () => inspectOrganismCheckpoint(directory, { verifyFullReplay: true })),
    check("resilience-interlock", () => interlockStatus(directory)),
    check("memory", () => memoryStats(directory)),
    check("memory-index", () => memoryIndexStatus(directory), { critical: false }),
    check("event-subscriptions", () => subscriptionStatus(directory)),
    check("approved-sources", () => ({
      total: listSources(directory).length,
      enabled: listSources(directory).filter(x => x.enabled).length,
    })),
    check("task-ledger", () => ({ rules: rules(directory).length,
      tasks: tasks(directory).length })),
    check("evolution", () => {
      const state = labStatus(directory);
      return { revision: state.active.revision, proposals: state.proposed };
    }),
    check("worker-mesh", () => meshStatus(directory, now)),
    check("event-delivery", () => deliveryStatus(directory)),
    check("operational-metrics", () => metricsStatus(directory)),
    check("deployment-persistence-proof", () => persistenceStatus(directory), { critical: false }),
    check("intelligence", () => {
      const state = intelligenceStatus(directory, now);
      return { enabled: state.enabled, remainingCallsToday: state.remainingCallsToday };
    }),
    check("disk-free", () => disk(directory), { critical: false }),
    check("resident-memory", () => ({
      rssBytes: process.memoryUsage().rss,
      overPrototypeBudget: process.memoryUsage().rss > HIGH_RSS,
    }), { critical: false }),
  ];
  const criticalFailures = checks.filter(x => !x.ok && x.severity === "critical");
  const warnings = checks.filter(x => x.severity === "warning" && !x.ok);
  const mode = checks.find(x => x.name === "resilience-interlock")?.value?.mode ?? "unknown";
  const lowDisk = checks.find(x => x.name === "disk-free")?.value?.lowSpace;
  return {
    schema: 1,
    checkedAt: now,
    ok: criticalFailures.length === 0 && !lowDisk,
    readyForWork: criticalFailures.length === 0 && !lowDisk && mode === "running",
    mode,
    criticalCount: criticalFailures.length,
    warningCount: warnings.length + Number(Boolean(lowDisk)),
    checks,
  };
}

function expectation(name, passed, kind = "automatic") {
  return { name, passed: Boolean(passed), evidence: kind };
}

export function hostingPreflight(
  directory = dataDirectory(), env = process.env,
  { runningReleaseRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..") } = {},
) {
  const rawPath = env.ELDRITCH_NATIVE_DATA;
  const normalized = rawPath ? resolve(rawPath) : null;
  const sections = normalized?.split(/[\\/]+/).map(s => s.toLowerCase()) ?? [];
  const isPrivatePath = Boolean(normalized) &&
    !sections.some(s => ["public_html", "htdocs", "wwwroot", "public"].includes(s));
  const token = env.ELDRITCH_NATIVE_TOKEN;
  const diagnostics = doctor(directory);
  const attest = (key) => env[key] === "1";
  // A witnessed cross-process marker and an intact release are both required.
  // Neither can prove the human performed an actual Hostinger redeployment.
  let measuredPersistence = false;
  try {
    measuredPersistence = persistenceStatus(directory).verified;
  } catch {
    measuredPersistence = false;
  }
  let releaseVerified = false;
  try {
    releaseVerified = typeof env.ELDRITCH_RELEASE_ROOT === "string" &&
      isAbsolute(env.ELDRITCH_RELEASE_ROOT) &&
      resolve(env.ELDRITCH_RELEASE_ROOT) === resolve(runningReleaseRoot) &&
      verifyRelease(env.ELDRITCH_RELEASE_ROOT).valid;
  } catch {
    releaseVerified = false;
  }
  const checks = [
    expectation("explicit-absolute-persistent-path",
      typeof rawPath === "string" && isAbsolute(rawPath) && normalized === resolve(directory)),
    expectation("private-non-web-root-path", isPrivatePath),
    expectation("protected-token-present",
      typeof token === "string" && token.length >= 64 &&
      token.length <= 256 && !/\s/.test(token)),
    expectation("managed-web-mode-explicit", env.ELDRITCH_NATIVE_WEB_MODE === "1"),
    expectation("managed-host-binding", env.ELDRITCH_NATIVE_HOST === "0.0.0.0"),
    expectation("local-storage-diagnostics", diagnostics.ok),
    expectation("measured-cross-process-storage-challenge",
      measuredPersistence, "process-continuity-evidence"),
    expectation("verified-running-release-inventory",
      releaseVerified, "artifact-checksum-and-path-binding"),
    expectation("provider-storage-persistence-attested",
      attest("ELDRITCH_HOSTING_PERSISTENCE_VERIFIED"), "operator-attestation"),
    expectation("provider-tls-termination-attested",
      attest("ELDRITCH_HOSTING_TLS_VERIFIED"), "operator-attestation"),
    expectation("single-writer-storage-attested",
      attest("ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED"), "operator-attestation"),
    expectation("scheduled-job-constraints-attested",
      attest("ELDRITCH_HOSTING_CRON_VERIFIED"), "operator-attestation"),
  ];
  return {
    schema: 1,
    passed: checks.every(x => x.passed),
    actualRemoteDeploymentVerified: false,
    attestationOnly: true,
    checks,
    note: "Cross-process proof and release hashes are local evidence. Operator attestations do not independently prove Hostinger persistence, TLS, concurrency, or actual deployment.",
  };
}
