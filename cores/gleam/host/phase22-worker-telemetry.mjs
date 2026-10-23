// Phase 22: authenticated worker heartbeat telemetry and bounded admission hints.
// Heartbeat samples are self-reported by a credentialed worker, NOT attestation.
// Read-only policy; the mesh coordinator owns the atomic ledger and lease fencing.
import os from "node:os";
import { canWorkerPerform } from "./phase21-worker-routing.mjs";

const MiB = 1024 * 1024;
const MAX_MIB = 16 * 1024 * 1024; // 16 TiB bounded telemetry envelope
const MAX_CORES = 512;
export const CAPACITY_MAX_AGE_MS = 90_000;
export const CAPACITY_MIN_FREE_MIB = 64;
export const CAPACITY_MAX_LOAD_MILLI = 4_000; // 4.0 load/core; NOT CPU utilization
const PLATFORMS = new Set(["linux", "darwin", "win32", "other"]);
const good = (v,lo,hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const exact = (o, expected) => Object.keys(o).sort().join(",") ===
  [...expected].sort().join(",");

export function sampleWorkerTelemetry() {
  // Only public aggregate capacity indicators, never machine identifiers.
  const logicalCores = Math.max(1, Math.min(MAX_CORES,
    typeof os.availableParallelism === "function" ?
      os.availableParallelism() : os.cpus().length));
  const platform = os.platform();
  // Windows does not expose the OS 1-minute load average via Node.js.
  const load = platform === "win32" ? null : os.loadavg()[0] / logicalCores;
  const totalMemoryMiB = Math.min(MAX_MIB,Math.max(1,Math.floor(os.totalmem()/MiB)));
  const freeMemoryMiB = Math.min(totalMemoryMiB,
    Math.max(0,Math.floor(os.freemem()/MiB)));
  return {
    schema: 1,
    platform: PLATFORMS.has(platform) ? platform : "other",
    logicalCores,
    totalMemoryMiB,
    freeMemoryMiB,
    loadPerCoreMilli: load === null || !Number.isFinite(load) ? null :
      Math.max(0, Math.min(16000,Math.round(load * 1000))),
  };
}

export function validateWorkerTelemetry(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !exact(input,["schema","platform","logicalCores","totalMemoryMiB",
        "freeMemoryMiB","loadPerCoreMilli"]) ||
      input.schema !== 1 || !PLATFORMS.has(input.platform) ||
      !good(input.logicalCores,1,MAX_CORES) ||
      !good(input.totalMemoryMiB,1,MAX_MIB) ||
      !good(input.freeMemoryMiB,0,input.totalMemoryMiB) ||
      (input.loadPerCoreMilli !== null &&
        !good(input.loadPerCoreMilli,0,16000)) ||
      (input.platform === "win32" && input.loadPerCoreMilli !== null)) {
    throw Error("Invalid bounded worker telemetry report");
  }
  return {
    schema: 1,
    platform: input.platform,
    logicalCores: input.logicalCores,
    totalMemoryMiB: input.totalMemoryMiB,
    freeMemoryMiB: input.freeMemoryMiB,
    loadPerCoreMilli: input.loadPerCoreMilli,
  };
}

export function validateWorkerCapacityLedger(state) {
  for (const worker of state.workers) {
    if (worker.telemetry === undefined) continue; // Old workers need no migration.
    const saved = worker.telemetry;
    if (!saved || typeof saved !== "object" || Array.isArray(saved) ||
        !exact(saved,["schema","platform","logicalCores","totalMemoryMiB",
          "freeMemoryMiB","loadPerCoreMilli","receivedAt"]) ||
        !good(saved.receivedAt,0,Number.MAX_SAFE_INTEGER) ||
        saved.receivedAt > worker.lastSeenMs) {
      throw Error("Persisted worker capacity telemetry malformed");
    }
    const {receivedAt, ...body} = saved;
    validateWorkerTelemetry(body);
  }
  return true;
}

export function workerCapacityState(worker, now) {
  if (!good(now,0,Number.MAX_SAFE_INTEGER)) {
    throw Error("Invalid capacity decision clock");
  }
  if (!worker.enabled) return {status:"disabled",eligible:false,ageMs:null};
  if (!worker.telemetry) {
    return {status:"unmeasured-legacy",eligible:true,ageMs:null};
  }
  const row=worker.telemetry;
  const ageMs=now-row.receivedAt;
  // Clock skew and stale measurement do NOT pretend to be current capacity.
  // Preserve compatibility for older/isolated hosts instead of deadlocking.
  if (ageMs < 0 || ageMs > CAPACITY_MAX_AGE_MS) {
    return {status:"stale-telemetry",eligible:true,ageMs:ageMs<0?null:ageMs};
  }
  if (row.freeMemoryMiB < CAPACITY_MIN_FREE_MIB) {
    return {status:"memory-pressure",eligible:false,ageMs};
  }
  if (row.loadPerCoreMilli !== null &&
      row.loadPerCoreMilli > CAPACITY_MAX_LOAD_MILLI) {
    return {status:"load-pressure",eligible:false,ageMs};
  }
  return {status:"capacity-available",eligible:true,ageMs};
}

export function capacityDiagnostics(state, now, offlineMs=90_000) {
  if (!good(now,0,Number.MAX_SAFE_INTEGER) ||
      !good(offlineMs,1000,3_600_000)) throw Error("Invalid capacity snapshot clock");
  validateWorkerCapacityLedger(state);
  const occupied = new Set(state.jobs.filter(j => j.state === "leased")
    .map(j => j.lease.workerId));
  const workers=state.workers.map(worker => {
    const status=workerCapacityState(worker,now);
    const online=worker.enabled && worker.lastSeenMs > 0 &&
      worker.lastSeenMs <= now && now-worker.lastSeenMs <= offlineMs;
    const row=worker.telemetry;
    return {
      id:worker.id, online, enabled:worker.enabled,
      occupied:occupied.has(worker.id),
      capacityStatus:status.status, eligibleForNewClaim:status.eligible,
      telemetryAgeMs:status.ageMs,
      telemetrySource:row?"authenticated-worker-self-report":"unmeasured",
      platform:row?.platform??null,
      logicalCores:row?.logicalCores??null,
      totalMemoryMiB:row?.totalMemoryMiB??null,
      freeMemoryMiB:row?.freeMemoryMiB??null,
      loadPerCoreMilli:row?.loadPerCoreMilli??null,
    };
  });
  const counts={
    workers:workers.length,
    fresh:workers.filter(w=>w.capacityStatus==="capacity-available").length,
    pressure:workers.filter(w=>["memory-pressure","load-pressure"].includes(w.capacityStatus)).length,
    stale:workers.filter(w=>w.capacityStatus==="stale-telemetry").length,
    unmeasured:workers.filter(w=>w.capacityStatus==="unmeasured-legacy").length,
    online:workers.filter(w=>w.online).length,
  };
  const workerById = new Map(state.workers.map(worker => [worker.id, worker]));
  const readyJobs=state.jobs.filter(job=>job.state==="pending" && job.readyAt<=now);
  const queue=readyJobs.map(job=>{
    const compatible=workers.filter(w=>canWorkerPerform(workerById.get(w.id),job.spec));
    const available=compatible.filter(w=>w.online && !w.occupied && w.eligibleForNewClaim);
    const pressed=compatible.filter(w=>w.online && !w.occupied && !w.eligibleForNewClaim);
    return {
      id:job.id,type:job.spec.type,
      compatibleWorkers:compatible.length,capacityAvailable:available.length,
      status:!compatible.length?"no-compatible-profile":
        available.length?"ready-to-claim":
        pressed.length?"compatible-workers-under-pressure":"compatible-workers-unavailable",
    };
  });
  return {
    schema:1,at:now,readOnly:true,automaticFailover:false,
    telemetryTrust:"authenticated-worker-self-report-not-hardware-attestation",
    cpuMetric:"normalized-one-minute-os-load-not-cpu-utilization",
    memoryMetric:"os-free-memory-not-available-cache-adjusted-memory",
    admissionPolicy:{
      maxTelemetryAgeMs:CAPACITY_MAX_AGE_MS,
      minFreeMemoryMiB:CAPACITY_MIN_FREE_MIB,
      maxLoadPerCoreMilli:CAPACITY_MAX_LOAD_MILLI,
      staleTelemetryKeepsLegacyEligibility:true,
    },
    counts,workers,
    readyQueue:{
      total:queue.length,
      readyToClaim:queue.filter(q=>q.status==="ready-to-claim").length,
      blockedByPressure:queue.filter(q=>q.status==="compatible-workers-under-pressure").length,
      noCompatibleProfile:queue.filter(q=>q.status==="no-compatible-profile").length,
      temporarilyUnavailable:queue.filter(q=>q.status==="compatible-workers-unavailable").length,
      jobs:queue.slice(0,24),truncated:Math.max(0,queue.length-24),
    },
  };
}
