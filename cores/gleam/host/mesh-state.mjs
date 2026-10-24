// ELDRITCH phase 5: single-coordinator, durable, fenced remote work ledger.
// All mutations share ONE atomic state document under the host's exclusive lock.
// This is single-host coordination, NOT a cross-host transactional database.
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive, readIdentity } from "./store.mjs";
import { validateWork, verifyResult, workFingerprint } from "./mesh-work.mjs";
import { assertRunning, interlockStatus } from "./resilience-state.mjs";
import { validatePersistedJob } from "./mesh-integrity.mjs";
import {
  MAX_TASK_PLANS, STAGE_ACK, DISPATCH_ACK, prepareTaskPlan,
  assertTaskPlans, findTaskPlan, taskPlanProjection, eligibleTaskNodes, taskKey,
} from "./phase17-task-plans.mjs";
import {
  WORKFLOW_STAGE_ACK, WORKFLOW_STEP_ACK, MAX_WORKFLOWS,
  compileWorkflow, validateWorkflowLedger, workflowById,
  workflowView, eligibleWorkflowJobs,
} from "./phase18-result-workflow.mjs";
import {
  WORKFLOW_POLICY_ACK, WORKFLOW_CHECKPOINT_ACK,
  MAX_WORKFLOW_CHECKPOINTS, MAX_WORKFLOW_INTERVAL,
  validateWorkflowCheckpoints, validateWorkflowPolicy,
  enforceWorkflowPolicy, buildWorkflowCheckpoint,
  inspectWorkflowCheckpoints, planWorkflowContinuation,
} from "./phase19-workflow-checkpoints.mjs";
import {
  WORKFLOW_RECOVERY_ACK, MAX_WORKFLOW_RECOVERY_RECEIPTS,
  expiredWorkflowCandidates, workflowFailureDiagnostics,
  newWorkflowRecoveryReceipt, validateWorkflowRecoveryReceipts,
  inspectWorkflowRecoveries,
} from "./phase20-workflow-recovery.mjs";
import {
  WORKER_ROUTING_ACK, configuredWorkerRouting, workerRouting,
  routingProfileDigest, validateRoutingLedger,
  selectPendingForWorker, routingDiagnostics,
} from "./phase21-worker-routing.mjs";
import {
  validateWorkerTelemetry, validateWorkerCapacityLedger,
  workerCapacityState, capacityDiagnostics,
} from "./phase22-worker-telemetry.mjs";
import {
  DISTRIBUTION_ACK, configuredDistribution, distributionDigest,
  validateDistributionLedger, distributionDecision, distributionDiagnostics,
} from "./phase23-worker-distribution.mjs";
import {
  SCHEDULER_ACK, boundedSchedulerConfig, schedulerConfigDigest,
  validateSchedulerLedger, chooseWorkerJob, schedulerSnapshot,
  schedulerPreview,
} from "./phase24-scarcity-scheduler.mjs";

const MAX_WORKERS = 16;
const MAX_JOBS = 256;
const MAX_JOB_ARCHIVES = 16;
const MAX_TERMINAL_PER_ARCHIVE = 64;
const TERMINAL = new Set(["done", "dead", "cancelled"]);
const MAX_AUDIT = 2048;
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 3;
const WORKER_OFFLINE_MS = 90_000;
const WORKER_ID = /^[a-z][a-z0-9-]{1,47}$/;
const JOB_KEY = /^[a-zA-Z0-9:_./-]{1,128}$/;
const MAX_BACKOFF_MS = 300_000;
const MIN_RECOVERY_INTERVAL_MS = 60_000;
const MAX_RECOVERY_INTERVAL_MS = 3_600_000;
const MAX_RECOVERY_BATCH = 8;
const MAX_RECOVERY_RECEIPTS = 64;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const digest = (v) => createHash("sha256").update(v).digest("hex");
const location = (dir) => join(dir, "mesh-state.json");

// Defaults are the operational protocol. Bounded overrides let isolated
// recovery drills observe expiry/backoff without waiting a full minute.
function protocolTiming(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(name + " must be an integer between " + minimum + " and " + maximum);
  }
  return value;
}

function leaseDurationMs() {
  return protocolTiming("ELDRITCH_MESH_LEASE_MS", LEASE_MS, 1_000, LEASE_MS);
}

function backoffBaseMs() {
  return protocolTiming("ELDRITCH_MESH_BACKOFF_BASE_MS", 1_000, 1, 1_000);
}

function timestamp(now) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid coordinator clock");
  return now;
}

function defaults() {
  return { schema: 1, workers: [], jobs: [], audit: [], createdAt: Date.now() };
}

function checkAudit(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_AUDIT) {
    throw new Error("Invalid mesh audit ledger");
  }
  let previous = "0".repeat(64);
  for (const [index, row] of entries.entries()) {
    const { hash, ...body } = row;
    if (body.number !== index + 1 || body.previous !== previous ||
        digest(JSON.stringify(body)) !== hash) {
      throw new Error("Mesh audit chain integrity mismatch");
    }
    previous = hash;
  }
}

function load(dir) {
  const file = location(dir);
  if (!existsSync(file)) {
    if (existsSync(join(dir, "identity.json")) && readIdentity(dir).meshRequired === true) {
      throw Error("Required mesh ledger missing; restore a verified backup");
    }
    return defaults();
  }
  const data = readJsonFile(file, "Distributed mesh ledger");
  if (data?.schema !== 1 || !Array.isArray(data.jobs) ||
      !Array.isArray(data.workers) || data.jobs.length > MAX_JOBS ||
      data.workers.length > MAX_WORKERS ||
      new Set(data.workers.map(w => w.id)).size !== data.workers.length ||
      new Set(data.jobs.map(j => j.id)).size !== data.jobs.length ||
      new Set(data.jobs.map(j => j.key)).size !== data.jobs.length) {
    throw new Error("Mesh ledger schema, size, or uniqueness failure");
  }
  checkAudit(data.audit);
  const archives = data.auditArchives ?? [];
  if (!Array.isArray(archives) || archives.length > 16) throw Error("Invalid mesh audit archives");
  let previousArchive = "0".repeat(64);
  for (const [index, archive] of archives.entries()) {
    const { hash, ...body } = archive;
    if (body.number !== index + 1 || body.previous !== previousArchive ||
        hash !== digest(JSON.stringify(body))) throw Error("Mesh archive integrity mismatch");
    checkAudit(body.entries);
    if (index > 0 && (body.entries[0]?.action !== "audit-archive" ||
        body.entries[0]?.details?.hash !== previousArchive)) {
      throw Error("Mesh historical audit archive anchor mismatch");
    }
    previousArchive = hash;
  }
  if (data.audit[0]?.action === "audit-archive" &&
      (data.audit[0].details?.hash !== archives.at(-1)?.hash ||
       data.audit[0].details?.archive !== archives.length)) {
    throw Error("Mesh active audit archive anchor mismatch");
  }
  if (archives.length && data.audit[0]?.action !== "audit-archive") {
    throw Error("Mesh active audit archive anchor missing");
  }
  for (const w of data.workers) {
    if (!WORKER_ID.test(w.id || "") ||
        !/^[0-9a-f]{64}$/.test(w.tokenHash || "") ||
        typeof w.enabled !== "boolean" ||
        !Number.isSafeInteger(w.lastSeenMs)) {
      throw new Error("Invalid worker record");
    }
  }
  const workerIds = new Set(data.workers.map(worker => worker.id));
  const verifyJob = job => {
    validateWork(job.spec);
    if (!JOB_KEY.test(job.key || "") ||
        !["pending", "leased", "done", "dead", "cancelled"].includes(job.state) ||
        !Number.isSafeInteger(job.fence) || job.fence < 0 ||
        !Number.isSafeInteger(job.attempts) ||
        job.attempts < 0 || job.attempts > MAX_ATTEMPTS) {
      throw new Error("Invalid job ledger record");
    }
    validatePersistedJob(job, workerIds);
  };
  for (const job of data.jobs) verifyJob(job);
  const jobArchives = data.jobArchives ?? [];
  if (!Array.isArray(jobArchives) || jobArchives.length > MAX_JOB_ARCHIVES) {
    throw Error("Invalid terminal-job archives");
  }
  let previousJobArchive = "0".repeat(64);
  const seenIds = new Set(data.jobs.map(job => job.id));
  const seenKeys = new Set(data.jobs.map(job => job.key));
  for (const [index, archive] of jobArchives.entries()) {
    if (!archive || typeof archive !== "object") throw Error("Invalid terminal-job archive");
    const { hash, ...body } = archive;
    if (body.number !== index + 1 || body.previous !== previousJobArchive ||
        !Number.isSafeInteger(body.at) || body.at < 0 ||
        !Array.isArray(body.jobs) || !body.jobs.length ||
        body.jobs.length > MAX_TERMINAL_PER_ARCHIVE ||
        hash !== digest(JSON.stringify(body))) {
      throw Error("Terminal-job archive integrity mismatch");
    }
    for (const job of body.jobs) {
      verifyJob(job);
      if (!TERMINAL.has(job.state) || seenIds.has(job.id) || seenKeys.has(job.key)) {
        throw Error("Archived job must be terminal with unique identity and key");
      }
      seenIds.add(job.id);
      seenKeys.add(job.key);
    }
    previousJobArchive = hash;
  }
  if ((data.jobArchiveHead ?? "0".repeat(64)) !== previousJobArchive) {
    throw Error("Terminal-job archive anchor mismatch");
  }
  const schedule = data.recoverySchedule;
  if (schedule !== undefined && (!schedule || typeof schedule !== "object" ||
      Array.isArray(schedule) || typeof schedule.enabled !== "boolean" ||
      !Number.isSafeInteger(schedule.intervalMs) ||
      schedule.intervalMs < MIN_RECOVERY_INTERVAL_MS ||
      schedule.intervalMs > MAX_RECOVERY_INTERVAL_MS ||
      !Number.isSafeInteger(schedule.maxPerRun) || schedule.maxPerRun < 1 ||
      schedule.maxPerRun > MAX_RECOVERY_BATCH ||
      (schedule.lastRunAt !== null &&
        (!Number.isSafeInteger(schedule.lastRunAt) || schedule.lastRunAt < 0)) ||
      !Number.isSafeInteger(schedule.runs) || schedule.runs < 0 ||
      !Number.isSafeInteger(schedule.recovered) || schedule.recovered < 0)) {
    throw Error("Mesh recovery schedule invalid");
  }
  // The recovery evidence lives in this SAME atomic ledger, not a sidecar.
  // Old Phase 14 ledgers legitimately have no history until the first tick.
  const receipts = data.recoveryReceipts ?? [];
  if (!Array.isArray(receipts) || receipts.length > MAX_RECOVERY_RECEIPTS ||
      (data.recoveryReceiptsRequired === true && !Array.isArray(data.recoveryReceipts))) {
    throw Error("Recovery receipt history missing or exceeds capacity");
  }
  let receiptHead = "0".repeat(64);
  let receiptTime = -1;
  for (const [index, receipt] of receipts.entries()) {
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
      throw Error("Recovery receipt malformed");
    }
    const { hash, ...body } = receipt;
    if (body.number !== index + 1 || body.previous !== receiptHead ||
        !Number.isSafeInteger(body.at) || body.at <= receiptTime ||
        !Number.isSafeInteger(body.recovered) || body.recovered < 0 ||
        body.recovered > MAX_RECOVERY_BATCH ||
        !Number.isSafeInteger(body.remainingExpired) || body.remainingExpired < 0 ||
        !Number.isSafeInteger(body.intervalMs) ||
        body.intervalMs < MIN_RECOVERY_INTERVAL_MS ||
        body.intervalMs > MAX_RECOVERY_INTERVAL_MS ||
        !Number.isSafeInteger(body.maxPerRun) || body.maxPerRun < 1 ||
        body.maxPerRun > MAX_RECOVERY_BATCH ||
        body.recovered > body.maxPerRun ||
        !SHA256_HEX.test(body.fencedBatchDigest || "") ||
        !SHA256_HEX.test(hash || "") ||
        digest(JSON.stringify(body)) !== hash) {
      throw Error("Recovery receipt chain integrity mismatch");
    }
    receiptHead = hash;
    receiptTime = body.at;
  }
  // An internally checksummed receipt must also be anchored to the mesh's
  // pre-existing auditable event chain (including archived audit pages).
  const auditProofs = new Set([...archives.flatMap(page => page.entries),
    ...data.audit].filter(row => row.action === "scheduled-recovery-tick")
    .map(row => row.details?.receiptHash + ":" + row.at + ":" + row.details?.recovered));
  for (const receipt of receipts) {
    if (!auditProofs.has(receipt.hash + ":" + receipt.at + ":" + receipt.recovered)) {
      throw Error("Recovery receipt is not anchored in mesh audit");
    }
  }
  assertTaskPlans(data);
  validateWorkflowLedger(data);
  validateWorkflowCheckpoints(data);
  validateWorkflowRecoveryReceipts(data);
  validateRoutingLedger(data);
  validateWorkerCapacityLedger(data);
  validateDistributionLedger(data);
  validateSchedulerLedger(data);
  return data;
}

function save(dir, state) {
  writeAtomicJSON(location(dir), state);
  // Commit the ledger before requiring it. A crash between these writes leaves
  // a valid legacy ledger; reversing the order could strand a fresh identity.
  const identityFile = join(dir, "identity.json");
  if (existsSync(identityFile)) {
    const identity = readIdentity(dir);
    if (identity.meshRequired !== true) {
      writeAtomicJSON(identityFile, { ...identity, meshRequired: true });
    }
  }
}

function mutate(dir, action) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return withExclusive(dir, () => {
    const state = load(dir);
    const result = action(state);
    save(dir, state);
    return result;
  });
}

function audit(state, action, now, details) {
  if (state.audit.length >= MAX_AUDIT) throw new Error("Mesh audit capacity reached");
  const previous = state.audit.at(-1)?.hash ?? "0".repeat(64);
  const body = {
    number: state.audit.length + 1, at: now,
    action, details, previous,
  };
  state.audit.push({ ...body, hash: digest(JSON.stringify(body)) });
}

function requireWorker(state, id) {
  if (typeof id !== "string" || !WORKER_ID.test(id)) {
    throw new Error("Invalid worker ID");
  }
  const worker = state.workers.find(x => x.id === id);
  if (!worker || !worker.enabled) throw new Error("Worker not authorized or disabled");
  return worker;
}

function publicWorker(worker, now = Date.now()) {
  return {
    id: worker.id,
    enabled: worker.enabled,
    createdAt: worker.createdAt,
    lastSeenMs: worker.lastSeenMs,
    online: worker.enabled && worker.lastSeenMs > 0 &&
      now - worker.lastSeenMs <= WORKER_OFFLINE_MS &&
      now >= worker.lastSeenMs,
    registeredJobs: worker.completed,
  };
}

function safeJob(job, includeSpec = false) {
  const {
    id, key, state, attempts, fence, readyAt, createdAt,
    updatedAt, lease, result, lastError, sourceHash,
  } = job;
  return {
    id, key, state, attempts, fence, readyAt, createdAt, updatedAt,
    lease: lease ? {
      workerId: lease.workerId, fence: lease.fence,
      expiresAt: lease.expiresAt,
    } : null,
    result, lastError, sourceHash,
    ...(includeSpec ? { spec: job.spec } : {}),
  };
}

export function workerAuth(dir, id, token) {
  // Compare fixed-length hashes rather than bearer strings.
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token) ||
      typeof id !== "string" || !WORKER_ID.test(id)) return false;
  const state = load(dir);
  const worker = state.workers.find(x => x.id === id);
  if (!worker || !worker.enabled) return false;
  return timingSafeEqual(
    Buffer.from(worker.tokenHash, "hex"),
    Buffer.from(digest(token), "hex"),
  );
}

export function provisionWorker(dir = dataDirectory(), id, now = Date.now()) {
  timestamp(now);
  if (typeof id !== "string" || !WORKER_ID.test(id)) {
    throw new Error("Worker IDs: 2–48 lowercase letters, digits and hyphens");
  }
  const secret = randomBytes(32).toString("hex");
  const worker = mutate(dir, (state) => {
    assertRunning(dir, "provisionWorker");
    if (state.workers.length >= MAX_WORKERS) throw new Error("Worker limit reached");
    if (state.workers.some(x => x.id === id)) throw new Error("Worker already exists");
    const entry = {
      id, tokenHash: digest(secret), enabled: true,
      createdAt: now, lastSeenMs: 0, completed: 0,
    };
    state.workers.push(entry);
    audit(state, "provision-worker", now, { workerId: id });
    return publicWorker(entry, now);
  });
  // The credential is returned only now; neither status nor backups contain plaintext.
  return { worker, token: secret };
}

export function disableWorker(dir = dataDirectory(), id, now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    const worker = requireWorker(state, id);
    worker.enabled = false;
    let revoked = 0;
    for (const job of state.jobs) {
      if (job.state === "leased" && job.lease.workerId === id) {
        revoke(state, job, now, "worker-disabled");
        revoked++;
      }
    }
    audit(state, "disable-worker", now, { workerId: id, revoked });
    return { workerId: id, enabled: false, revoked };
  });
}

export function listWorkers(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  return load(dir).workers.map(w => publicWorker(w, now));
}

export function submitJob(dir = dataDirectory(), rawSpec, key = null, now = Date.now()) {
  timestamp(now);
  const spec = validateWork(rawSpec);
  const fingerprint = workFingerprint(spec);
  const idempotencyKey = key ?? "work:" + fingerprint;
  if (typeof idempotencyKey !== "string" || !JOB_KEY.test(idempotencyKey)) {
    throw new Error("Invalid job idempotency key");
  }
  return mutate(dir, (state) => {
    assertRunning(dir, "submitJob");
    const existing = [...state.jobs, ...(state.jobArchives ?? []).flatMap(a => a.jobs)]
      .find(j => j.key === idempotencyKey);
    if (existing) {
      if (existing.specFingerprint !== fingerprint) {
        throw new Error("Idempotency key was previously used with different content");
      }
      return { duplicate: true, job: safeJob(existing) };
    }
    if (state.jobs.length >= MAX_JOBS) {
      throw new Error("Mesh queue is full; archive completed jobs");
    }
    const job = {
      id: randomUUID(), key: idempotencyKey, spec, specFingerprint: fingerprint,
      sourceHash: spec.sourceHash ?? null,
      state: "pending", attempts: 0, fence: 0, lease: null,
      readyAt: now, createdAt: now, updatedAt: now,
      result: null, receipt: null, lastError: null,
    };
    state.jobs.push(job);
    audit(state, "enqueue", now, { jobId: job.id, key: idempotencyKey });
    return { duplicate: false, job: safeJob(job) };
  });
}

function revoke(state, job, now, why) {
  job.lease = null;
  job.receipt = null;
  job.updatedAt = now;
  job.lastError = why;
  // Any old worker completion uses an obsolete fence and is rejected.
  job.fence++;
  if (job.attempts >= MAX_ATTEMPTS) {
    job.state = "dead";
    job.readyAt = null;
  } else {
    job.state = "pending";
    job.readyAt = now + Math.min(MAX_BACKOFF_MS,
      2 ** job.attempts * backoffBaseMs());
  }
  audit(state, "requeue-or-dead", now, {
    jobId: job.id, reason: why, attempts: job.attempts, state: job.state,
  });
}

function sweepInPlace(state, now) {
  let expired = 0;
  for (const job of state.jobs) {
    if (job.state === "leased" && job.lease.expiresAt <= now) {
      revoke(state, job, now, "lease-expired");
      expired++;
    }
  }
  return expired;
}

export function sweepExpired(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => ({ expired: sweepInPlace(state, now) }));
}

export function heartbeatWorker(dir, id, now = Date.now(), telemetry = undefined) {
  timestamp(now);
  // Validate before entering the lock: malformed reports never advance liveness.
  const normalized = telemetry === undefined ? null :
    validateWorkerTelemetry(telemetry);
  return mutate(dir, (state) => {
    const worker = requireWorker(state, id);
    if (normalized && now < worker.lastSeenMs) {
      throw Error("Worker telemetry coordinator clock moved backwards");
    }
    worker.lastSeenMs = Math.max(worker.lastSeenMs, now);
    if (normalized) {
      worker.telemetry = { ...normalized, receivedAt: now };
    }
    return { workerId: id, coordinatorMs: now, status: "available",
      telemetryAccepted: Boolean(normalized) };
  });
}

export function claimJob(dir, id, now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    assertRunning(dir, "claimJob");
    const worker = requireWorker(state, id);
    worker.lastSeenMs = Math.max(worker.lastSeenMs, now);
    sweepInPlace(state, now);
    // A worker cannot tell whether a response was lost after the coordinator
    // committed the claim. Return its still-live lease on a repeated claim so
    // reconnects are idempotent and cannot acquire a second active job.
    const active = state.jobs.find(job =>
      job.state === "leased" && job.lease?.workerId === id);
    if (active) {
      return {
        coordinatorMs: now,
        job: {
          id: active.id, key: active.key, spec: active.spec,
          leaseId: active.lease.leaseId,
          fence: active.lease.fence, expiresAt: active.lease.expiresAt,
          retry: true,
        },
      };
    }
    // First honor idempotent existing leases, then route only a compatible
    // bounded job. Incompatible work stays queued for a capable worker.
    const capacity = workerCapacityState(worker, now);
    const pending = capacity.eligible ?
      chooseWorkerJob(state, worker, now) : null;
    if (!pending) return { job: null, coordinatorMs: now };
    const decision = distributionDecision(state, worker, pending, now);
    if (!decision.permit) {
      return { job: null, coordinatorMs: now,
        reason: decision.reason, retryAfterMs: decision.retryAfterMs };
    }
    if (state.phase23Distribution?.enabled &&
        (worker.phase23Claims??0) >= Number.MAX_SAFE_INTEGER) {
      throw Error("Worker distribution claim counter exhausted");
    }
    pending.attempts++;
    pending.fence++;
    pending.state = "leased";
    pending.updatedAt = now;
    pending.lease = {
      workerId: id, leaseId: randomUUID(),
      fence: pending.fence, issuedAt: now,
      expiresAt: now + leaseDurationMs(),
    };
    if (state.phase23Distribution?.enabled) {
      worker.phase23Claims = (worker.phase23Claims??0) + 1;
    }
    audit(state, "claim", now, {
      jobId: pending.id, workerId: id,
      fence: pending.fence, attempts: pending.attempts,
    });
    return {
      coordinatorMs: now,
      job: {
        id: pending.id, key: pending.key, spec: pending.spec,
        leaseId: pending.lease.leaseId,
        fence: pending.fence, expiresAt: pending.lease.expiresAt,
      },
    };
  });
}

function leaseMatches(state, workerId, jobId, leaseId, fence, now) {
  requireWorker(state, workerId);
  if (typeof jobId !== "string" || typeof leaseId !== "string" ||
      !Number.isSafeInteger(fence)) throw new Error("Invalid lease receipt");
  const job = state.jobs.find(j => j.id === jobId);
  if (!job) throw new Error("Unknown job");
  if (job.state !== "leased" || !job.lease ||
      job.lease.workerId !== workerId ||
      job.lease.leaseId !== leaseId ||
      job.lease.fence !== fence ||
      job.lease.expiresAt <= now) {
    throw new Error("Stale, expired, or unauthorized lease receipt");
  }
  return job;
}

// Scoped read-only reconciliation remains available while stopped. Unknown or
// future receipts are errors, never permission to discard worker-local evidence.
export function inspectReceipt(dir, workerId, jobId, leaseId, fence, now = Date.now()) {
  timestamp(now);
  const state = load(dir);
  requireWorker(state, workerId);
  if (typeof jobId !== "string" || typeof leaseId !== "string" ||
      !Number.isSafeInteger(fence) || fence < 1) throw Error("Invalid lease receipt");
  const job = [...state.jobs, ...(state.jobArchives ?? []).flatMap(a => a.jobs)]
    .find(row => row.id === jobId);
  if (!job || fence > job.fence) throw Error("Unknown lease receipt");
  const accepted = job.state === "done" && job.receipt?.workerId === workerId &&
    job.receipt.leaseId === leaseId && job.receipt.fence === fence;
  const active = job.state === "leased" && job.lease?.workerId === workerId &&
    job.lease.leaseId === leaseId && job.lease.fence === fence && job.lease.expiresAt > now;
  // Same-fence mismatches must not reveal another worker's lease status.
  if (!accepted && job.fence === fence && job.lease &&
      (job.lease.workerId !== workerId || job.lease.leaseId !== leaseId)) throw Error("Unauthorized lease receipt");
  return { jobId, fence, currentFence: job.fence, status: accepted ? "accepted" : active ? "active" : "stale" };
}

export function renewLease(dir, workerId, jobId, leaseId, fence, now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    assertRunning(dir, "renewLease");
    const job = leaseMatches(state, workerId, jobId, leaseId, fence, now);
    job.lease.expiresAt = now + leaseDurationMs();
    job.updatedAt = now;
    requireWorker(state, workerId).lastSeenMs = now;
    return { renewed: true, jobId, expiresAt: job.lease.expiresAt, fence };
  });
}

export function finishJob(dir, workerId, jobId, leaseId, fence, result, now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    assertRunning(dir, "finishJob");
    const worker = requireWorker(state, workerId);
    const job = [...state.jobs, ...(state.jobArchives ?? []).flatMap(a => a.jobs)]
      .find(j => j.id === jobId);
    if (!job) throw new Error("Unknown job");
    if (job.state === "done" && job.receipt &&
        job.receipt.workerId === workerId &&
        job.receipt.leaseId === leaseId && job.receipt.fence === fence) {
      verifyResult(job.spec, result);
      return { duplicate: true, job: safeJob(job) };
    }
    if (!state.jobs.includes(job)) {
      throw Error("Stale, expired, or unauthorized archived completion receipt");
    }
    leaseMatches(state, workerId, jobId, leaseId, fence, now);
    const verified = verifyResult(job.spec, result);
    job.state = "done";
    job.updatedAt = now;
    job.result = verified;
    job.receipt = { workerId, leaseId, fence };
    job.lease = null;
    job.lastError = null;
    worker.lastSeenMs = Math.max(worker.lastSeenMs, now);
    worker.completed++;
    audit(state, "complete", now, { jobId, workerId, fence });
    return { duplicate: false, job: safeJob(job) };
  });
}

export function failJob(dir, workerId, jobId, leaseId, fence,
  reason = "worker-error", now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    assertRunning(dir, "failJob");
    const job = leaseMatches(state, workerId, jobId, leaseId, fence, now);
    revoke(state, job, now, String(reason).slice(0, 120));
    return { job: safeJob(job) };
  });
}

export function cancelJob(dir = dataDirectory(), jobId, now = Date.now()) {
  timestamp(now);
  return mutate(dir, (state) => {
    const job = state.jobs.find(j => j.id === jobId);
    if (!job || !["pending", "leased"].includes(job.state)) {
      throw new Error("Job is not cancellable");
    }
    job.fence++;
    job.lease = null;
    job.state = "cancelled";
    job.readyAt = null;
    job.updatedAt = now;
    audit(state, "cancel", now, { jobId });
    return safeJob(job);
  });
}

export function listJobs(dir = dataDirectory(), limit = 50, includeSpec = false) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_JOBS) {
    throw new Error("Invalid job list limit");
  }
  return load(dir).jobs.slice(-limit).map(j => safeJob(j, includeSpec));
}

export function meshStatus(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  const state = load(dir);
  const counts = {
    pending: 0, leased: 0, done: 0, dead: 0, cancelled: 0,
  };
  for (const job of state.jobs) counts[job.state]++;
  return {
    schema: state.schema,
    workersTotal: state.workers.length,
    workersOnline: state.workers.filter(w => publicWorker(w, now).online).length,
    counts,
    leasesExpiredPendingSweep: state.jobs.filter(j =>
      j.state === "leased" && j.lease.expiresAt <= now).length,
    auditEntries: state.audit.length,
    diagnostics: {
      readyJobs: state.jobs.filter(job => job.state === "pending" && job.readyAt <= now).length,
      delayedRetries: state.jobs.filter(job => job.state === "pending" && job.readyAt > now).length,
      retriedJobs: state.jobs.filter(job => job.attempts > 1).length,
      oldestPendingAgeMs: state.jobs.filter(job => job.state === "pending")
        .reduce((age, job) => Math.max(age, Math.max(0, now - job.createdAt)), 0),
      queueSlotsRemaining: MAX_JOBS - state.jobs.length,
      auditSlotsRemaining: MAX_AUDIT - state.audit.length,
      archives: (state.auditArchives ?? []).length,
      archiveSlotsRemaining: 16 - (state.auditArchives ?? []).length,
      terminalArchivedJobs: (state.jobArchives ?? []).reduce((total, a) => total + a.jobs.length, 0),
      terminalJobArchives: (state.jobArchives ?? []).length,
      terminalJobArchiveSlotsRemaining: MAX_JOB_ARCHIVES - (state.jobArchives ?? []).length,
      queueCapacityReached: state.jobs.length === MAX_JOBS,
      auditCapacityReached: state.audit.length === MAX_AUDIT,
    },
    coordinator: "single-host-file-ledger",
    multiHostWriteSafe: false,
  };
}

// Explicit operator-only retention of terminal jobs. Full specs, results,
// receipts, fences and idempotency keys remain inside the SAME atomic ledger:
// archiving releases active queue slots without weakening retries or replay.
export function archiveTerminalJobs(
  dir = dataDirectory(), acknowledgement, now = Date.now(),
) {
  timestamp(now);
  if (acknowledgement !== "ARCHIVE_TERMINAL_MESH_JOBS") {
    throw Error("Explicit ARCHIVE_TERMINAL_MESH_JOBS acknowledgement required");
  }
  return mutate(dir, state => {
    if (interlockStatus(dir).workAllowed) throw Error("Pause ELDRITCH before terminal-job archival");
    if (state.jobs.some(job => job.state === "leased")) {
      throw Error("Active leases prevent terminal-job archival");
    }
    const archives = state.jobArchives ?? [];
    if (archives.length >= MAX_JOB_ARCHIVES) {
      throw Error("Terminal-job archive capacity reached; inspect and plan verified offline migration");
    }
    const jobs = state.jobs.filter(job => TERMINAL.has(job.state))
      .slice(0, MAX_TERMINAL_PER_ARCHIVE);
    if (!jobs.length) return { archived: 0, archives: archives.length };
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity reached; archive audit before terminal-job archival");
    }
    const body = {
      number: archives.length + 1,
      previous: state.jobArchiveHead ?? "0".repeat(64),
      at: now, jobs,
    };
    const archive = { ...body, hash: digest(JSON.stringify(body)) };
    const selected = new Set(jobs.map(job => job.id));
    state.jobs = state.jobs.filter(job => !selected.has(job.id));
    state.jobArchives = [...archives, archive];
    state.jobArchiveHead = archive.hash;
    audit(state, "terminal-job-archive", now, {
      number: archive.number, count: jobs.length, hash: archive.hash,
    });
    return {
      archived: jobs.length, archives: state.jobArchives.length,
      active: state.jobs.length, hash: archive.hash,
    };
  });
}

export function inspectTerminalJobArchives(dir = dataDirectory()) {
  const state = load(dir);
  return {
    verified: true,
    active: state.jobs.length,
    totalArchived: (state.jobArchives ?? []).reduce((count, entry) =>
      count + entry.jobs.length, 0),
    archives: (state.jobArchives ?? []).map(({ number, at, hash, jobs }) => ({
      number, at, hash, jobs: jobs.length,
      states: jobs.reduce((counts, job) => {
        counts[job.state] = (counts[job.state] ?? 0) + 1;
        return counts;
      }, {}),
    })),
  };
}

export function auditEntries(dir = dataDirectory(), count = 50) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 200) {
    throw new Error("Invalid mesh audit limit");
  }
  return load(dir).audit.slice(-count);
}

export function inspectMeshArchives(dir = dataDirectory(), number = null, limit = 50) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Error("Invalid archive inspection limit");
  const state = load(dir); // Verify ALL retained history before reporting any.
  const archives = state.auditArchives ?? [];
  if (number === null) return {
    verified: true, archives: archives.map(archive => ({
      number: archive.number, at: archive.at, hash: archive.hash,
      entries: archive.entries.length,
    })), activeEntries: state.audit.length,
  };
  if (!Number.isSafeInteger(number) || number < 1) throw Error("Invalid archive number");
  const archive = archives.find(item => item.number === number);
  if (!archive) throw Error("Mesh archive not found");
  return { verified: true, number, hash: archive.hash, entries: archive.entries.slice(-limit) };
}

// Retain the complete old audit inside the SAME atomic document. This avoids
// a multi-file crash window and keeps existing backup/restore coverage.
export function archiveMeshAudit(dir = dataDirectory(), acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== "ARCHIVE_MESH_AUDIT") throw Error("Explicit ARCHIVE_MESH_AUDIT required");
  return mutate(dir, state => {
    if (interlockStatus(dir).workAllowed) throw Error("Pause ELDRITCH before archiving mesh audit");
    if (state.jobs.some(job => job.state === "leased")) throw Error("Active leases prevent archival");
    const archives = state.auditArchives ?? [];
    if (archives.length >= 16) throw Error("Mesh archive capacity reached; verified offline recovery required");
    if (!state.audit.length) return { archived: 0, archives: archives.length };
    const body = { number: archives.length + 1, at: now,
      previous: archives.at(-1)?.hash ?? "0".repeat(64), entries: state.audit };
    const archive = { ...body, hash: digest(JSON.stringify(body)) };
    state.auditArchives = [...archives, archive];
    state.audit = [];
    audit(state, "audit-archive", now, { archive: archive.number, hash: archive.hash });
    return { archived: body.entries.length, archives: state.auditArchives.length, hash: archive.hash };
  });
}


// Fence active worker receipts on pause/emergency before allowing resumption.
// No new claims are created while the safety interlock is engaged.
export function revokeActiveLeases(
  dir = dataDirectory(),
  reason = "operator-safety-interlock",
  now = Date.now(),
) {
  timestamp(now);
  if (reason !== "operator-safety-interlock") {
    throw new Error("Only operator interlock revocation is supported");
  }
  return mutate(dir, (state) => {
    let revoked = 0;
    for (const job of state.jobs) {
      if (job.state === "leased") {
        revoke(state, job, now, reason);
        revoked++;
      }
    }
    if (revoked) audit(state, "operator-revoke-leases", now, { revoked });
    return { revoked };
  });
}

// Phase 14: operator-configured, bounded local recovery cadence.
// External cron may invoke a tick, but no background task is installed.
// All changes (including cooldown) share ONE durable mesh ledger commit.
export function recoveryScheduleStatus(dir = dataDirectory()) {
  const schedule = load(dir).recoverySchedule;
  return schedule ? { configured: true, ...schedule } :
    { configured: false, enabled: false };
}

export function configureRecoverySchedule(dir = dataDirectory(), enabled,
  intervalMs = 300_000, maxPerRun = 4, acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== "CONFIGURE_MESH_RECOVERY_SCHEDULE") {
    throw Error("Explicit CONFIGURE_MESH_RECOVERY_SCHEDULE required");
  }
  if (typeof enabled !== "boolean" ||
      !Number.isSafeInteger(intervalMs) ||
      intervalMs < MIN_RECOVERY_INTERVAL_MS ||
      intervalMs > MAX_RECOVERY_INTERVAL_MS ||
      !Number.isSafeInteger(maxPerRun) ||
      maxPerRun < 1 || maxPerRun > MAX_RECOVERY_BATCH) {
    throw Error("Recovery schedule requires boolean enabled, 60000–3600000 ms interval and 1–8 leases");
  }
  return mutate(dir, state => {
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before changing recovery schedule");
    }
    state.recoverySchedule = {
      enabled, intervalMs, maxPerRun, lastRunAt: null, runs: 0, recovered: 0,
    };
    audit(state, "recovery-schedule-configured", now, {
      enabled, intervalMs, maxPerRun,
    });
    return { configured: true, ...state.recoverySchedule };
  });
}

export function planScheduledRecovery(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  const state = load(dir);
  const schedule = state.recoverySchedule;
  const safety = interlockStatus(dir);
  const expired = state.jobs.filter(job =>
    job.state === "leased" && job.lease.expiresAt <= now);
  const due = Boolean(schedule?.enabled &&
    (schedule.lastRunAt === null || now >= schedule.lastRunAt + schedule.intervalMs));
  const clockRegressed = Boolean(schedule && schedule.lastRunAt !== null &&
    now < schedule.lastRunAt);
  return {
    configured: Boolean(schedule),
    enabled: Boolean(schedule?.enabled),
    mode: safety.mode,
    due: due && safety.workAllowed,
    clockRegressed,
    totalExpired: expired.length,
    batchLimit: schedule?.maxPerRun ?? 0,
    wouldReclaim: schedule?.enabled && due && safety.workAllowed ?
      Math.min(expired.length, schedule.maxPerRun) : 0,
    nextDueAt: schedule?.lastRunAt === null || !schedule ? null :
      schedule.lastRunAt + schedule.intervalMs,
    readOnly: true, executionPerformed: false,
    // No remote worker is chosen; work may only be claimed under a new fence.
    automaticFailover: false,
  };
}

// Read-only receipt inspection, never changes the durable mesh ledger.
export function inspectRecoveryReceipts(dir = dataDirectory(), limit = 20) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RECOVERY_RECEIPTS) {
    throw Error("Recovery receipt limit must be 1–64");
  }
  const state = load(dir);
  const receipts = state.recoveryReceipts ?? [];
  return { verified: true, readOnly: true, capacity: MAX_RECOVERY_RECEIPTS,
    count: receipts.length, head: receipts.at(-1)?.hash ?? "0".repeat(64),
    entries: receipts.slice(-limit) };
}

export function runScheduledRecovery(dir = dataDirectory(),
  acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== "RUN_SCHEDULED_MESH_RECOVERY") {
    throw Error("Explicit RUN_SCHEDULED_MESH_RECOVERY required");
  }
  return mutate(dir, state => {
    // This check happens INSIDE the existing exclusive ledger lock, making
    // an interlock transition and a sweep mutually exclusive on this host.
    assertRunning(dir, "scheduledRecovery");
    const schedule = state.recoverySchedule;
    if (!schedule?.enabled) throw Error("Mesh recovery schedule disabled");
    if (schedule.lastRunAt !== null && now < schedule.lastRunAt) {
      throw Error("Coordinator clock moved backwards; recovery blocked");
    }
    if (schedule.lastRunAt !== null &&
        now - schedule.lastRunAt < schedule.intervalMs) {
      return { skipped: true, reason: "cooldown", recovered: 0,
        nextDueAt: schedule.lastRunAt + schedule.intervalMs };
    }
    if (schedule.runs === Number.MAX_SAFE_INTEGER ||
        schedule.recovered > Number.MAX_SAFE_INTEGER - schedule.maxPerRun) {
      throw Error("Recovery counters exhausted; operator review required");
    }
    const candidates = state.jobs.filter(job =>
      job.state === "leased" && job.lease.expiresAt <= now)
      .sort((a, b) => a.lease.expiresAt - b.lease.expiresAt ||
        a.id.localeCompare(b.id)).slice(0, schedule.maxPerRun);
    const receipts = state.recoveryReceipts ?? [];
    if (receipts.length >= MAX_RECOVERY_RECEIPTS) {
      throw Error("Recovery receipt history full; operator review required");
    }
    if (receipts.length && now <= receipts.at(-1).at) {
      throw Error("Recovery receipt clock not monotonic");
    }
    // Reserve one additional audit slot for a durable tick-level reference.
    // Fail BEFORE any revocation if audit or receipt storage has run out.
    if (state.audit.length + candidates.length + 1 > MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents scheduled recovery");
    }
    const batchProof = candidates.map(job => ({
      id: job.id, fence: job.fence, expiresAt: job.lease.expiresAt,
    }));
    const fencedBatchDigest = digest(JSON.stringify(batchProof));
    for (const job of candidates) revoke(state, job, now, "scheduled-lease-expired");
    const remainingExpired = state.jobs.filter(job =>
      job.state === "leased" && job.lease.expiresAt <= now).length;
    const body = {
      number: receipts.length + 1, at: now, recovered: candidates.length,
      remainingExpired, intervalMs: schedule.intervalMs,
      maxPerRun: schedule.maxPerRun, fencedBatchDigest,
      previous: receipts.at(-1)?.hash ?? "0".repeat(64),
    };
    const receipt = { ...body, hash: digest(JSON.stringify(body)) };
    state.recoveryReceipts = [...receipts, receipt];
    state.recoveryReceiptsRequired = true;
    audit(state, "scheduled-recovery-tick", now, {
      receiptHash: receipt.hash, recovered: candidates.length,
    });
    schedule.lastRunAt = now;
    schedule.runs++;
    schedule.recovered += candidates.length;
    return {
      skipped: false, recovered: candidates.length,
      receiptHash: receipt.hash,
      remainingExpired,
      nextDueAt: now + schedule.intervalMs,
      automaticWorkerAssignment: false,
    };
  });
}

// Phase 17: atomic and explicitly owner-approved DAG-to-mesh bridge.
// Plans and their idempotency keys are inside the same single-host ledger.
export function dryRunTaskPlan(raw) {
  const compiled = prepareTaskPlan(raw);
  return {
    schema: 1, id: compiled.id, digest: compiled.digest,
    nodes: compiled.nodes.map(n => ({
      id: n.id, type: n.type, dependsOn: n.dependsOn, cost: n.cost,
    })),
    waves: compiled.waves, totalCost: compiled.totalCost,
    readOnly: true, staged: false, dispatched: false,
    automaticExecution: false,
  };
}

export function stageTaskPlan(dir = dataDirectory(), raw,
  acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== STAGE_ACK) {
    throw Error("Explicit STAGE_APPROVED_MESH_PLAN acknowledgement required");
  }
  const compiled = prepareTaskPlan(raw);
  readIdentity(dir); // Never create a new organism because of a plan.
  return mutate(dir, state => {
    assertRunning(dir, "stageTaskPlan");
    const existing = (state.phase17Plans ?? []).find(p => p.id === compiled.id);
    if (existing) {
      if (existing.digest !== compiled.digest) {
        throw Error("Plan ID reused with different content");
      }
      return { duplicate: true, id: existing.id, digest: existing.digest,
        stagedAt: existing.stagedAt };
    }
    if ((state.phase17Plans ?? []).length >= MAX_TASK_PLANS) {
      throw Error("Phase 17 plan capacity exhausted");
    }
    if (state.audit.length + 1 > MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents staging");
    }
    const row = { schema: 1, id: compiled.id, digest: compiled.digest,
      compiled, stagedAt: now, updatedAt: now, launched: {}, ticks: 0 };
    state.phase17Plans = [...(state.phase17Plans ?? []), row];
    state.phase17PlansRequired = true;
    audit(state, "phase17-plan-stage", now, {
      id: compiled.id, digest: compiled.digest,
      nodes: compiled.nodes.length, cost: compiled.totalCost,
    });
    return { duplicate: false, id: compiled.id,
      digest: compiled.digest, stagedAt: now };
  });
}

export function inspectTaskPlan(dir = dataDirectory(), id, now = Date.now()) {
  timestamp(now);
  return taskPlanProjection(load(dir), id, now);
}

export function listTaskPlans(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  const state = load(dir);
  return { schema: 1, readOnly: true,
    plans: (state.phase17Plans ?? []).map(row => {
      const view = taskPlanProjection(state, row.id, now);
      return { id: view.id, digest: view.digest, stagedAt: view.stagedAt,
        ticks: view.ticks, counts: view.counts };
    }) };
}

export function dispatchTaskPlan(dir = dataDirectory(), id,
  acknowledgement, limit = 4, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== DISPATCH_ACK) {
    throw Error("Explicit DISPATCH_APPROVED_MESH_PLAN acknowledgement required");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 8) {
    throw Error("Phase 17 dispatch batch must be 1–8");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    assertRunning(dir, "dispatchTaskPlan");
    const plan = findTaskPlan(state, id);
    if (now < plan.updatedAt) throw Error("Plan coordinator clock moved backwards");
    const candidates = eligibleTaskNodes(state, id, limit);
    if (!candidates.length) {
      return { id: plan.id, digest: plan.digest,
        dispatched: 0, skipped: true, reason: "no-eligible-nodes" };
    }
    if (state.jobs.length + candidates.length > MAX_JOBS) {
      throw Error("Mesh queue capacity prevents atomic plan dispatch");
    }
    if (state.audit.length + candidates.length + 1 > MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents atomic plan dispatch");
    }
    const existingKeys = new Set([...state.jobs,
      ...(state.jobArchives ?? []).flatMap(a => a.jobs)].map(j => j.key));
    const prepared = candidates.map(node => {
      const key = taskKey(plan.digest, node.id);
      if (existingKeys.has(key)) throw Error("Plan key collision in mesh ledger");
      const spec = validateWork({ type: node.type, ...node.input });
      return { node, key, spec, fingerprint: workFingerprint(spec) };
    });
    const delivered = [];
    for (const { node, key, spec, fingerprint } of prepared) {
      const job = {
        id: randomUUID(), key, spec, specFingerprint: fingerprint,
        sourceHash: spec.sourceHash ?? null,
        state: "pending", attempts: 0, fence: 0, lease: null,
        readyAt: now, createdAt: now, updatedAt: now,
        result: null, receipt: null, lastError: null,
      };
      state.jobs.push(job);
      plan.launched[node.id] = key;
      delivered.push({ nodeId: node.id, jobId: job.id, key });
      audit(state, "phase17-plan-node-enqueue", now, {
        planId: plan.id, digest: plan.digest, nodeId: node.id,
        jobId: job.id, key,
      });
    }
    plan.ticks++;
    plan.updatedAt = now;
    audit(state, "phase17-plan-dispatch", now, {
      id: plan.id, digest: plan.digest,
      batch: delivered.length, ticks: plan.ticks,
    });
    return { id: plan.id, digest: plan.digest,
      dispatched: delivered.length, skipped: false, jobs: delivered,
      workerAssignment: "existing-authorized-workers-only" };
  });
}

// Phase 18: explicitly staged/stepped result-dependent workflows.
// All workflow state, emitted jobs, and mesh audit entries commit atomically.
export function previewResultWorkflow(raw) {
  const workflow = compileWorkflow(raw);
  return {
    schema: 1, id: workflow.id, digest: workflow.digest,
    nodes: workflow.definitions.map(node => ({
      id: node.id, type: node.type,
      dependsOn: node.dependsOn, cost: node.cost,
      bindingSource: node.binding?.source ?? null,
      boundFields: node.binding?.fields ?? [],
    })),
    waves: workflow.compiled.waves, totalCost: workflow.compiled.totalCost,
    readOnly: true, staged: false, autoRun: false,
  };
}

export function stageResultWorkflow(dir = dataDirectory(), raw,
  acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKFLOW_STAGE_ACK) {
    throw Error("Explicit STAGE_VERIFIED_RESULT_WORKFLOW acknowledgement required");
  }
  const compiled = compileWorkflow(raw);
  readIdentity(dir);
  return mutate(dir, state => {
    assertRunning(dir, "stageResultWorkflow");
    const existing = (state.phase18Workflows ?? []).find(w => w.id === compiled.id);
    if (existing) {
      if (existing.digest !== compiled.digest) {
        throw Error("Workflow ID reused with different immutable definition");
      }
      return { duplicate: true, id: existing.id, digest: existing.digest };
    }
    if ((state.phase18Workflows ?? []).length >= MAX_WORKFLOWS) {
      throw Error("Phase 18 workflow limit reached");
    }
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents workflow staging");
    }
    state.phase18Workflows = [...(state.phase18Workflows ?? []), {
      ...compiled, stagedAt: now, updatedAt: now, ticks: 0, launched: {},
    }];
    state.phase18WorkflowsRequired = true;
    audit(state, "phase18-workflow-stage", now, {
      id: compiled.id, digest: compiled.digest,
      nodes: compiled.definitions.length,
    });
    return { duplicate: false, id: compiled.id, digest: compiled.digest };
  });
}

export function inspectResultWorkflow(dir = dataDirectory(), id, now = Date.now()) {
  timestamp(now);
  return workflowView(load(dir), id, now);
}

export function listResultWorkflows(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  const state = load(dir);
  return { schema: 1, readOnly: true,
    workflows: (state.phase18Workflows ?? []).map(w => {
      const view = workflowView(state, w.id, now);
      return { id: view.id, digest: view.digest,
        ticks: view.ticks, counts: view.counts };
    }),
  };
}

export function stepResultWorkflow(dir = dataDirectory(), id,
  acknowledgement, limit = 4, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKFLOW_STEP_ACK) {
    throw Error("Explicit STEP_VERIFIED_RESULT_WORKFLOW acknowledgement required");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4) {
    throw Error("Workflow step limit must be 1–4");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    assertRunning(dir, "stepResultWorkflow");
    const flow = workflowById(state, id);
    if (now < flow.updatedAt) throw Error("Workflow clock moved backwards");
    const guard = enforceWorkflowPolicy(flow, now, limit);
    if (guard.allowed === 0) {
      return { id: flow.id, digest: flow.digest,
        dispatched: 0, skipped: true, reason: guard.reason };
    }
    const prepared = eligibleWorkflowJobs(state, id, guard.allowed);
    if (!prepared.length) {
      return { id: flow.id, digest: flow.digest,
        dispatched: 0, skipped: true, reason: "no-eligible-nodes" };
    }
    if (state.jobs.length + prepared.length > MAX_JOBS) {
      throw Error("Mesh queue capacity prevents workflow batch");
    }
    if (state.audit.length + prepared.length + 1 > MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents workflow batch");
    }
    const existing = new Set([...state.jobs,
      ...(state.jobArchives ?? []).flatMap(a => a.jobs)].map(j => j.key));
    if (prepared.some(item => existing.has(item.key))) {
      throw Error("Workflow job key already exists");
    }
    const dispatched = [];
    for (const item of prepared) {
      const { nodeId, key, spec, fingerprint } = item;
      const job = {
        id: randomUUID(), key, spec, specFingerprint: fingerprint,
        sourceHash: spec.sourceHash ?? null,
        state: "pending", attempts: 0, fence: 0, lease: null,
        readyAt: now, createdAt: now, updatedAt: now,
        result: null, receipt: null, lastError: null,
      };
      state.jobs.push(job);
      flow.launched[nodeId] = key;
      dispatched.push({ nodeId, jobId: job.id, key });
      audit(state, "phase18-workflow-node-enqueue", now, {
        id: flow.id, digest: flow.digest,
        nodeId, jobId: job.id,
        specFingerprint: fingerprint,
      });
    }
    flow.ticks++;
    flow.updatedAt = now;
    if (flow.policy) flow.policy.lastDispatchAt = now;
    audit(state, "phase18-workflow-step", now, {
      id: flow.id, digest: flow.digest, batch: dispatched.length,
      ticks: flow.ticks,
    });
    return { id: flow.id, digest: flow.digest,
      dispatched: dispatched.length, skipped: false, jobs: dispatched,
      noWorkerAssigned: true, autoScheduleEnabled: false };
  });
}

// Phase 19: read-only replay recovery and owner-controlled bounded checkpoints.
export function configureResultWorkflowPolicy(dir = dataDirectory(), id,
  maxJobs, minIntervalMs, acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKFLOW_POLICY_ACK) {
    throw Error("Explicit CONFIGURE_VERIFIED_WORKFLOW_POLICY required");
  }
  if (!Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > 16 ||
      !Number.isSafeInteger(minIntervalMs) ||
      minIntervalMs < 0 || minIntervalMs > MAX_WORKFLOW_INTERVAL) {
    throw Error("Workflow policy requires maxJobs 1–16 and interval 0–3600000");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    // Editing the policy is permitted only while paused. This prevents the
    // operator from silently moving quotas during live job dispatch.
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before changing workflow policy");
    }
    const flow = workflowById(state, id);
    if (now < flow.updatedAt) throw Error("Workflow policy clock moved backwards");
    if (maxJobs < Object.keys(flow.launched).length) {
      throw Error("Workflow policy cannot invalidate already dispatched jobs");
    }
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents workflow policy change");
    }
    const previous = validateWorkflowPolicy(flow);
    flow.policy = {
      configuredAt: now, maxJobs, minIntervalMs,
      lastDispatchAt: previous?.lastDispatchAt ?? null,
    };
    flow.updatedAt = now;
    audit(state, "phase19-workflow-policy", now, {
      workflowId: flow.id, digest: flow.digest, maxJobs, minIntervalMs,
    });
    return { id: flow.id, configured: true, ...flow.policy };
  });
}

export function checkpointResultWorkflow(dir = dataDirectory(), id,
  acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKFLOW_CHECKPOINT_ACK) {
    throw Error("Explicit CHECKPOINT_VERIFIED_WORKFLOW required");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    // Evidence can be recorded while paused/emergency-stopped. No worker
    // lease, workflow dispatch, or safety interlock is modified.
    const flow = workflowById(state, id);
    const history = state.phase19Checkpoints ?? [];
    if (history.length >= MAX_WORKFLOW_CHECKPOINTS) {
      throw Error("Workflow checkpoint capacity reached");
    }
    if (history.length && now <= history.at(-1).at) {
      throw Error("Workflow checkpoint time must strictly increase");
    }
    if (now < flow.updatedAt) throw Error("Workflow checkpoint clock moved backwards");
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents workflow checkpoint");
    }
    const body = {
      number: history.length + 1, at: now,
      ...buildWorkflowCheckpoint(state, id, now),
      previous: history.at(-1)?.hash ?? "0".repeat(64),
    };
    const checkpoint = { ...body, hash: digest(JSON.stringify(body)) };
    state.phase19Checkpoints = [...history, checkpoint];
    state.phase19CheckpointsRequired = true;
    audit(state, "phase19-workflow-checkpoint", now, {
      workflowId: flow.id, hash: checkpoint.hash,
      ticks: flow.ticks, evidenceHash: body.evidenceHash,
    });
    return { recorded: true, id: flow.id, checkpoint,
      count: state.phase19Checkpoints.length, noExecution: true };
  });
}

export function workflowCheckpointHistory(dir = dataDirectory(), id,
  limit = 12) {
  return inspectWorkflowCheckpoints(load(dir), id, limit);
}

export function workflowContinuation(dir = dataDirectory(), id,
  now = Date.now()) {
  timestamp(now);
  return planWorkflowContinuation(load(dir), id, now);
}

// Phase 20: zero-side-effect failure diagnostics from an already verified ledger.
export function diagnoseResultWorkflow(dir = dataDirectory(), id,
  now = Date.now()) {
  timestamp(now);
  const report = workflowFailureDiagnostics(load(dir), id, now);
  const safety = interlockStatus(dir);
  return { ...report,
    safetyMode: safety.mode,
    recoveryAllowedNow: safety.workAllowed && report.recovery.candidates.length > 0 };
}

export function workflowRecoveryHistory(dir = dataDirectory(), id, limit = 16) {
  return inspectWorkflowRecoveries(load(dir), id, limit);
}

// Only explicitly authorized, already-expired leases are fenced. Do not
// create a new job, retry a dead letter, or automatically assign a worker.
export function recoverExpiredWorkflowLeases(dir = dataDirectory(), id,
  acknowledgement, limit = 4, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKFLOW_RECOVERY_ACK) {
    throw Error("Explicit RECOVER_EXPIRED_WORKFLOW_LEASES acknowledgement required");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4) {
    throw Error("Workflow recovery limit must be 1–4");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    assertRunning(dir, "recoverExpiredWorkflowLeases");
    const flow = workflowById(state, id);
    if (now < flow.updatedAt) {
      throw Error("Workflow recovery coordinator clock moved backwards");
    }
    const targets = expiredWorkflowCandidates(state, id, now, limit);
    if (!targets.length) {
      return { id, recovered: 0, skipped: true,
        reason: "no-expired-leases", noWorkerAssigned: true };
    }
    if ((state.phase20RecoveryReceipts ?? []).length >= MAX_WORKFLOW_RECOVERY_RECEIPTS) {
      throw Error("Workflow recovery receipts at capacity");
    }
    const history = state.phase20RecoveryReceipts ?? [];
    if (history.length && now <= history.at(-1).at) {
      throw Error("Workflow recovery receipt time must strictly increase");
    }
    if (state.audit.length + targets.length + 1 > MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents atomic workflow recovery");
    }
    const evidence = [];
    for (const {nodeId, job} of targets) {
      const oldFence = job.fence;
      revoke(state, job, now, "operator-workflow-lease-expired");
      evidence.push({ nodeId, id: job.id, oldFence,
        newFence: job.fence, state: job.state });
    }
    const receipt = newWorkflowRecoveryReceipt(state, id, now, evidence);
    state.phase20RecoveryReceipts = [...history, receipt];
    state.phase20RecoveryReceiptsRequired = true;
    audit(state, "phase20-workflow-recover", now, {
      id, digest: flow.digest, receiptHash: receipt.hash,
      recovered: evidence.length,
      deadLettered: receipt.deadLettered,
    });
    return { id, recovered: evidence.length,
      deadLettered: receipt.deadLettered,
      receiptHash: receipt.hash, jobs: evidence,
      skipped: false, newJobsCreated: 0, noWorkerAssigned: true };
  });
}

// Phase 21 — owner-configured capability boundaries for existing workers.
// Never replace credentials, provision workers, or change a live lease profile.
export function configureWorkerRouting(dir = dataDirectory(), id, mode,
  maxSamples, maxTextBytes, acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== WORKER_ROUTING_ACK) {
    throw Error("Explicit CONFIGURE_WORKER_ROUTING acknowledgement required");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    // Same exclusive single-host lock as claim and operator interlock.
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before configuring worker routing");
    }
    const worker = requireWorker(state, id);
    if (state.jobs.some(job => job.state === "leased" &&
        job.lease?.workerId === id)) {
      throw Error("Cannot change routing profile during an active worker lease");
    }
    const previous = workerRouting(worker);
    if (previous.source === "owner-configured" &&
        now <= previous.updatedAt) {
      throw Error("Worker routing configuration clock must increase");
    }
    if (previous.revision >= Number.MAX_SAFE_INTEGER) {
      throw Error("Worker routing revisions exhausted");
    }
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents routing configuration");
    }
    const profile = configuredWorkerRouting(mode,
      maxSamples, maxTextBytes, now, previous.revision + 1);
    worker.routing = profile;
    audit(state, "phase21-worker-routing", now, {
      workerId: id, revision: profile.revision,
      profileDigest: routingProfileDigest(profile),
    });
    return { workerId: id, configured: true,
      types: profile.types, maxSamples: profile.maxSamples,
      maxTextBytes: profile.maxTextBytes,
      revision: profile.revision,
      hardwareAutodiscovery: false };
  });
}

export function inspectWorkerRouting(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  return routingDiagnostics(load(dir), now, WORKER_OFFLINE_MS);
}

// Phase 22: read-only resource hints from authenticated worker heartbeat data.
// Capacity is not hardware attestation and never overrides existing allowlists.
export function inspectWorkerCapacity(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  return capacityDiagnostics(load(dir), now, WORKER_OFFLINE_MS);
}

// Phase 23: opt-in distribution is configured only while safely paused.
// Never reset worker identity, lease fencing, or job idempotency keys.
export function configureWorkerDistribution(dir = dataDirectory(),
  enabled, maxAhead, graceMs, acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== DISTRIBUTION_ACK) {
    throw Error("Explicit CONFIGURE_BOUNDED_WORKER_DISTRIBUTION required");
  }
  readIdentity(dir);
  return mutate(dir,state=>{
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before changing worker distribution");
    }
    const old=state.phase23Distribution;
    if (old && now<=old.updatedAt) {
      throw Error("Distribution configuration clock must increase");
    }
    if (old?.revision === Number.MAX_SAFE_INTEGER) {
      throw Error("Distribution revision capacity exhausted");
    }
    if (state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents distribution configuration");
    }
    const next=configuredDistribution(enabled,maxAhead,graceMs,now,
      (old?.revision??0)+1);
    state.phase23Distribution=next;
    state.phase23DistributionRequired=true;
    audit(state,"phase23-distribution-configure",now,{
      revision:next.revision,digest:distributionDigest(next),
    });
    return {configured:true,...next,noAutomaticWorkerAssignment:true};
  });
}

export function inspectWorkerDistribution(dir = dataDirectory(), now = Date.now()) {
  timestamp(now);
  return distributionDiagnostics(load(dir),now);
}

// Phase 24: an opt-in bounded scarcity policy, never a push dispatcher.
// Changes require an explicitly paused operator; credentials and leases stay.
export function configureScarcityScheduler(dir = dataDirectory(), enabled,
  scanLimit, maxBypassMs, acknowledgement, now = Date.now()) {
  timestamp(now);
  if (acknowledgement !== SCHEDULER_ACK) {
    throw Error("Explicit CONFIGURE_SCARCITY_AWARE_SCHEDULER required");
  }
  readIdentity(dir);
  return mutate(dir, state => {
    if (interlockStatus(dir).mode !== "paused") {
      throw Error("Pause ELDRITCH before changing the scarcity scheduler");
    }
    const previous=state.phase24Scheduler;
    if(previous && now<=previous.updatedAt) {
      throw Error("Scheduler policy timestamp must advance");
    }
    if(previous?.revision===Number.MAX_SAFE_INTEGER) {
      throw Error("Scheduler policy revisions exhausted");
    }
    if(state.audit.length >= MAX_AUDIT) {
      throw Error("Mesh audit capacity prevents scheduler policy");
    }
    const config=boundedSchedulerConfig(enabled,scanLimit,maxBypassMs,
      now,(previous?.revision??0)+1);
    state.phase24Scheduler=config;
    state.phase24SchedulerRequired=true;
    audit(state,"phase24-scheduler-configure",now,{
      revision:config.revision,digest:schedulerConfigDigest(config),
    });
    return {configured:true,...config,
      noBackgroundDispatch:true,existingLeasesUnchanged:true};
  });
}

export function inspectScarcityScheduler(dir = dataDirectory(),now=Date.now()) {
  timestamp(now);
  return schedulerSnapshot(load(dir),now);
}

export function previewScarcityForWorker(dir = dataDirectory(),id,now=Date.now()) {
  timestamp(now);
  return schedulerPreview(load(dir),id,now);
}
