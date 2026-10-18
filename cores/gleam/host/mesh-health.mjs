// Phase 13: passive, bounded, operator-facing single-host mesh health report.
// This module performs no recovery mutations, network calls, or worker actions.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDirectory, readIdentity } from "./store.mjs";
import { meshStatus, listJobs, listWorkers } from "./mesh-state.mjs";
import { interlockStatus } from "./resilience-state.mjs";

export function inspectMeshHealth(directory = dataDirectory(), now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw Error("Invalid health inspection timestamp");
  }
  // Do not treat an uninitialized directory as an empty, healthy cluster.
  if (!existsSync(join(directory, "identity.json"))) {
    throw Error("ELDRITCH identity missing; initialize explicitly before health inspection");
  }
  readIdentity(directory);
  const mesh = meshStatus(directory, now); // Validates persistent ledger and audit.
  const workers = listWorkers(directory, now);
  const jobs = listJobs(directory, 256);
  const safety = interlockStatus(directory);
  const workerViews = workers.map(worker => {
    const status = !worker.enabled ? "disabled" :
      worker.lastSeenMs === 0 ? "never_seen" :
      worker.lastSeenMs > now ? "clock_skew" :
      worker.online ? "online" : "offline";
    return {
      id: worker.id,
      status,
      lastSeenMs: worker.lastSeenMs,
      ageMs: worker.lastSeenMs === 0 || worker.lastSeenMs > now ?
        null : now - worker.lastSeenMs,
      completedJobs: worker.registeredJobs,
    };
  });
  const onlineIds = new Set(workerViews.filter(worker =>
    worker.status === "online").map(worker => worker.id));
  const offline = workerViews.filter(worker =>
    worker.status === "offline" || worker.status === "clock_skew");
  const expired = jobs.filter(job =>
    job.state === "leased" && job.lease?.expiresAt <= now);
  const stranded = jobs.filter(job =>
    job.state === "leased" && !onlineIds.has(job.lease?.workerId));
  const findings = [];
  if (offline.length) findings.push({
    code: "worker-unavailable", count: offline.length,
  });
  if (expired.length) findings.push({
    code: "lease-expired", count: expired.length,
  });
  if (stranded.length) findings.push({
    code: "lease-owner-unavailable", count: stranded.length,
  });
  if (mesh.diagnostics.readyJobs > 0 && onlineIds.size === 0) {
    findings.push({
      code: "ready-queue-without-online-worker",
      count: mesh.diagnostics.readyJobs,
    });
  }
  if (mesh.diagnostics.queueCapacityReached ||
      mesh.diagnostics.auditCapacityReached) {
    findings.push({ code: "capacity-exhausted", count: 1 });
  }
  // An emergency/paused state always wins over routine liveness grading.
  const condition = !safety.workAllowed ? "stopped" :
    expired.length || mesh.diagnostics.queueCapacityReached ||
    mesh.diagnostics.auditCapacityReached ? "critical" :
    findings.length ? "degraded" : "healthy";

  return {
    schema: 1,
    at: now,
    condition,
    interlock: safety.mode,
    readOnly: true,
    recoveryPerformed: false,
    localLedgerValidated: true,
    physicallyDistributed: false,
    singleCoordinator: true,
    workerTotals: {
      registered: workers.length,
      online: onlineIds.size,
      offline: offline.length,
      neverSeen: workerViews.filter(w => w.status === "never_seen").length,
      disabled: workerViews.filter(w => w.status === "disabled").length,
    },
    workers: workerViews,
    queue: { ...mesh.counts,
      ready: mesh.diagnostics.readyJobs,
      delayed: mesh.diagnostics.delayedRetries,
      expiredLeases: expired.length,
      leasesWithUnavailableOwner: stranded.length,
      remainingSlots: mesh.diagnostics.queueSlotsRemaining,
      auditSlotsRemaining: mesh.diagnostics.auditSlotsRemaining,
    },
    findings,
    recovery: {
      automaticRecoveryExecuted: false,
      // Existing sweep operation is operator-controlled and must not be run
      // by a passive health request, especially while emergency-stopped.
      expiredLeaseSweepPossible: safety.workAllowed && expired.length > 0,
      operatorReviewRequired: findings.length > 0,
    },
  };
}
