// Phase 23: optional bounded fairness for pull-based authenticated workers.
// This is NOT push scheduling, hardware attestation or cross-host consensus.
import { createHash } from "node:crypto";
import { canWorkerPerform } from "./phase21-worker-routing.mjs";
import { workerCapacityState } from "./phase22-worker-telemetry.mjs";

export const DISTRIBUTION_ACK = "CONFIGURE_BOUNDED_WORKER_DISTRIBUTION";
export const DISTRIBUTION_MAX_GRACE_MS = 30_000;
export const DISTRIBUTION_MAX_AHEAD = 16;
const good = (n,lo,hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const sha = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");

export function configuredDistribution(enabled, maxAhead, graceMs, updatedAt, revision) {
  if (typeof enabled !== "boolean" ||
      !good(maxAhead,1,DISTRIBUTION_MAX_AHEAD) ||
      !good(graceMs,0,DISTRIBUTION_MAX_GRACE_MS) ||
      !good(updatedAt,0,Number.MAX_SAFE_INTEGER) ||
      !good(revision,1,Number.MAX_SAFE_INTEGER)) {
    throw Error("Invalid bounded worker distribution configuration");
  }
  return { schema:1, enabled, maxAhead, graceMs, updatedAt, revision };
}

export function distributionDigest(p) { return sha(p); }

export function validateDistributionLedger(state) {
  const config = state.phase23Distribution;
  const audits = [...(state.auditArchives??[]).flatMap(a=>a.entries),
    ...(state.audit??[])].filter(e=>e.action==="phase23-distribution-configure");
  let previous = 0, latest = null;
  for (const e of audits) {
    if (!e.details ||
        !good(e.details.revision,1,Number.MAX_SAFE_INTEGER) ||
        e.details.revision !== previous+1 ||
        typeof e.details.digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(e.details.digest)) {
      throw Error("Phase 23 distribution audit integrity mismatch");
    }
    latest=e;
    previous=e.details.revision;
  }
  if (config === undefined) {
    if (latest || state.phase23DistributionRequired === true) {
      throw Error("Phase 23 distribution policy missing");
    }
  } else {
    if (!config || typeof config !== "object" || Array.isArray(config) ||
        Object.keys(config).sort().join(",") !==
          "enabled,graceMs,maxAhead,revision,schema,updatedAt") {
      throw Error("Invalid Phase 23 distribution schema");
    }
    const expected = configuredDistribution(config.enabled,
      config.maxAhead, config.graceMs, config.updatedAt, config.revision);
    if (!latest || latest.at !== config.updatedAt ||
        latest.details.revision !== config.revision ||
        latest.details.digest !== distributionDigest(expected)) {
      throw Error("Phase 23 distribution policy audit anchor mismatch");
    }
  }
  for (const worker of state.workers) {
    if (worker.phase23Claims !== undefined &&
        !good(worker.phase23Claims,0,Number.MAX_SAFE_INTEGER)) {
      throw Error("Phase 23 worker claim count corrupted");
    }
  }
  return config??null;
}

function onlineIdle(state,worker,now) {
  if (!worker.enabled || worker.lastSeenMs === 0 ||
      worker.lastSeenMs > now || now-worker.lastSeenMs>90_000) return false;
  if (state.jobs.some(j=>j.state==="leased" && j.lease?.workerId===worker.id)) return false;
  return workerCapacityState(worker,now).eligible;
}

export function distributionDecision(state,worker,job,now) {
  if (!good(now,0,Number.MAX_SAFE_INTEGER)) throw Error("Invalid distribution clock");
  const policy = state.phase23Distribution;
  if (!policy?.enabled || !job) {
    return { permit:true, reason:policy?.enabled?"no-candidate":"distribution-disabled" };
  }
  // A bounded grace for a more-idle compatible worker. No permanent
  // reservation or ownership transfer exists in a pull-based scheduler.
  const peers = state.workers.filter(candidate =>
    candidate.id!==worker.id && onlineIdle(state,candidate,now) &&
    canWorkerPerform(candidate,job.spec));
  if (peers.length===0) return {permit:true,reason:"no-idle-compatible-peer"};
  const own=worker.phase23Claims??0;
  const least=Math.min(...peers.map(p=>p.phase23Claims??0));
  if (own < least+policy.maxAhead) {
    return {permit:true,reason:"fairness-within-threshold"};
  }
  const ageMs=Math.max(0,now-job.readyAt);
  if (ageMs>=policy.graceMs) {
    return {permit:true,reason:"bounded-grace-elapsed"};
  }
  return {
    permit:false,reason:"prefer-idle-capable-worker",
    retryAfterMs:policy.graceMs-ageMs,
    candidateJobId:job.id,
    compatibleIdlePeers:peers.length,
  };
}

export function distributionDiagnostics(state,now) {
  if (!good(now,0,Number.MAX_SAFE_INTEGER)) throw Error("Invalid distribution report clock");
  const policy=validateDistributionLedger(state);
  const idle=state.workers.filter(w=>onlineIdle(state,w,now));
  return {
    schema:1, at:now, readOnly:true,
    coordination:"single-coordinator-pull-claims", automaticFailover:false,
    balancingEnabled:policy?.enabled??false,
    policy:policy?{
      maxAhead:policy.maxAhead,graceMs:policy.graceMs,
      revision:policy.revision,updatedAt:policy.updatedAt,
    }:null,
    workers:state.workers.map(w=>({
      id:w.id,enabled:w.enabled,
      online:w.lastSeenMs>0 && w.lastSeenMs<=now && now-w.lastSeenMs<=90_000,
      idleCompatibleForClaims:idle.includes(w),
      claimsSincePhase23: w.phase23Claims??0,
      capacityStatus:workerCapacityState(w,now).status,
    })),
    readyJobs:state.jobs.filter(j=>j.state==="pending"&&j.readyAt<=now).length,
    guarantees:{boundedDeferral:true,atMostOneActiveLeasePerWorker:true,
      doesNotReserveJobs:true,requiresWorkerPolling:true},
  };
}
