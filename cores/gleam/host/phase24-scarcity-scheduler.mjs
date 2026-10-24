// Phase 24: opt-in scarcity-aware bounded work selection for pull workers.
// Does NOT assign work, inspect devices, modify claims, or trust benchmarks.
import { createHash } from "node:crypto";
import { canWorkerPerform, selectPendingForWorker } from "./phase21-worker-routing.mjs";
import { workerCapacityState } from "./phase22-worker-telemetry.mjs";

export const SCHEDULER_ACK = "CONFIGURE_SCARCITY_AWARE_SCHEDULER";
export const MAX_SCARCITY_SCAN = 16;
export const MAX_SCARCITY_BYPASS_MS = 30_000;
const ok = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const hash = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");

export function boundedSchedulerConfig(enabled,scanLimit,maxBypassMs,updatedAt,revision) {
  if (typeof enabled!=="boolean" || !ok(scanLimit,2,MAX_SCARCITY_SCAN) ||
      !ok(maxBypassMs,0,MAX_SCARCITY_BYPASS_MS) ||
      !ok(updatedAt,0,Number.MAX_SAFE_INTEGER) ||
      !ok(revision,1,Number.MAX_SAFE_INTEGER)) {
    throw Error("Invalid Phase 24 scarcity scheduler configuration");
  }
  return {schema:1,enabled,scanLimit,maxBypassMs,updatedAt,revision};
}
export function schedulerConfigDigest(config) { return hash(config); }

export function validateSchedulerLedger(state) {
  const config=state.phase24Scheduler;
  const events=[...(state.auditArchives??[]).flatMap(a=>a.entries),
    ...(state.audit??[])].filter(e=>e.action==="phase24-scheduler-configure");
  let revision=0,last=null;
  for(const event of events) {
    const detail=event.details;
    if (!detail || !ok(detail.revision,1,Number.MAX_SAFE_INTEGER) ||
        detail.revision!==revision+1 ||
        !/^[a-f0-9]{64}$/.test(detail.digest??"")) {
      throw Error("Phase 24 scheduling configuration audit invalid");
    }
    revision=detail.revision;
    last=event;
  }
  if (config===undefined) {
    if(last || state.phase24SchedulerRequired===true) {
      throw Error("Phase 24 required scheduler policy missing");
    }
    return null;
  }
  if(!config || typeof config!=="object" || Array.isArray(config) ||
     Object.keys(config).sort().join(",")!==
       "enabled,maxBypassMs,revision,scanLimit,schema,updatedAt") {
    throw Error("Invalid Phase 24 persisted scheduler schema");
  }
  const normalized=boundedSchedulerConfig(config.enabled,config.scanLimit,
    config.maxBypassMs,config.updatedAt,config.revision);
  if(!last || last.at!==normalized.updatedAt ||
     last.details.revision!==normalized.revision ||
     last.details.digest!==schedulerConfigDigest(normalized)) {
    throw Error("Phase 24 scheduler audit anchor mismatch");
  }
  return normalized;
}

const isOnlineIdle=(state,worker,now)=>{
  if(!worker.enabled || worker.lastSeenMs===0 || worker.lastSeenMs>now ||
     now-worker.lastSeenMs>90_000) return false;
  if(state.jobs.some(j=>j.state==="leased"&&j.lease?.workerId===worker.id)) return false;
  return workerCapacityState(worker,now).eligible;
};

function peersForJob(state,claimant,job,now){
  return state.workers.filter(peer=>peer.id!==claimant.id &&
    isOnlineIdle(state,peer,now) && canWorkerPerform(peer,job.spec)).length;
}

// Scarcity heuristic: if a later eligible job has fewer other suitable idle
// workers, choose it so the claimant doesn't monopolize broadly routable jobs.
// Bound bypass by the ORIGINAL FIFO job's deadline; never reserve a job.
// No self-reported benchmark numbers influence the scheduler.
export function chooseWorkerJob(state,worker,now) {
  if(!ok(now,0,Number.MAX_SAFE_INTEGER)) throw Error("Invalid scheduler clock");
  const oldest=selectPendingForWorker(state,worker,now);
  const config=state.phase24Scheduler;
  if(!oldest || !config?.enabled) return oldest;
  if(now-oldest.readyAt>=config.maxBypassMs) return oldest;
  const candidates=state.jobs.filter(j=>j.state==="pending" &&
    j.readyAt<=now && canWorkerPerform(worker,j.spec))
    .sort((a,b)=>a.readyAt-b.readyAt||a.createdAt-b.createdAt||
      a.id.localeCompare(b.id)).slice(0,config.scanLimit);
  if(candidates.length<2) return oldest;
  let selected=oldest;
  let peerCount=peersForJob(state,worker,selected,now);
  for(const option of candidates.slice(1)){
    // Never divert away from an aged FIFO job. This avoids starvation
    // even with sustained waves of jobs requiring scarce workers.
    if(now-option.readyAt > config.maxBypassMs) continue;
    const count=peersForJob(state,worker,option,now);
    if(count<peerCount) {
      selected=option;
      peerCount=count;
      if(peerCount===0) break;
    }
  }
  return selected;
}

export function schedulerPreview(state,workerId,now) {
  if(!ok(now,0,Number.MAX_SAFE_INTEGER)) throw Error("Invalid scheduler preview clock");
  validateSchedulerLedger(state);
  const worker=state.workers.find(w=>w.id===workerId);
  if(!worker) throw Error("Unknown scheduler worker");
  const fifo=selectPendingForWorker(state,worker,now);
  const optimal=workerCapacityState(worker,now).eligible?
    chooseWorkerJob(state,worker,now):null;
  return {
    schema:1,readOnly:true,workerId,at:now,
    policyEnabled:state.phase24Scheduler?.enabled??false,
    fifoJobId:fifo?.id??null,
    proposedJobId:optimal?.id??null,
    changedSelection:Boolean(fifo&&optimal&&fifo.id!==optimal.id),
    capacityEligible:workerCapacityState(worker,now).eligible,
    dispatchPerformed:false,workerAssignmentPerformed:false,
    profilingBased:false,
  };
}

export function schedulerSnapshot(state,now) {
  if(!ok(now,0,Number.MAX_SAFE_INTEGER)) throw Error("Invalid scheduler snapshot clock");
  const cfg=validateSchedulerLedger(state);
  const workers=state.workers.map(w=>schedulerPreview(state,w.id,now));
  return {
    schema:1,readOnly:true,at:now,
    enabled:cfg?.enabled??false,
    config:cfg?{scanLimit:cfg.scanLimit,maxBypassMs:cfg.maxBypassMs,
      revision:cfg.revision,updatedAt:cfg.updatedAt}:null,
    proposals:workers,alteredSelections:workers.filter(w=>w.changedSelection).length,
    noNewWorkerCredentials:true,noBackgroundDispatcher:true,
  };
}
