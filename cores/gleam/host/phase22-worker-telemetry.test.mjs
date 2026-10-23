// Phase 22: aggregate authenticated telemetry, admission pressure and old-client compatibility.
// Only disposable single-host state and isolated loopback HTTP.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { serve } from "./cli.mjs";
import { workOnce } from "./worker.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  CAPACITY_MAX_AGE_MS, sampleWorkerTelemetry, validateWorkerTelemetry,
} from "./phase22-worker-telemetry.mjs";
import {
  provisionWorker, heartbeatWorker, submitJob, claimJob, finishJob,
  listJobs, inspectWorkerCapacity, inspectWorkerRouting, workerAuth,
} from "./mesh-state.mjs";
const T=1_700_000_000_000;
const ledger=d=>join(d,"mesh-state.json");
const healthy={
  schema:1,platform:"linux",logicalCores:4,totalMemoryMiB:8192,
  freeMemoryMiB:4096,loadPerCoreMilli:200,
};
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"eldritch-phase22-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  birth(dir);
  return dir;
}

test("worker samples only bounded machine-wide aggregate OS counters",()=>{
  const metrics=sampleWorkerTelemetry();
  assert.deepEqual(validateWorkerTelemetry(metrics),metrics);
  assert.equal(Object.hasOwn(metrics,"hostname"),false);
  assert.equal(Object.hasOwn(metrics,"pid"),false);
  assert.equal(Object.hasOwn(metrics,"ip"),false);
  assert.equal(Object.hasOwn(metrics,"token"),false);
  assert.ok(metrics.logicalCores>=1);
});

test("invalid bounds, unwanted properties and forged Windows CPU load fail closed",()=>{
  for(const bad of [
    {...healthy,logicalCores:0}, {...healthy,totalMemoryMiB:0},
    {...healthy,freeMemoryMiB:8193}, {...healthy,freeMemoryMiB:-1},
    {...healthy,loadPerCoreMilli:16001}, {...healthy,platform:"macos"},
    {...healthy,platform:"win32",loadPerCoreMilli:300},
    {...healthy,hostname:"sensitive"},
    {...healthy,loadPerCoreMilli:Infinity},
  ]) assert.throws(()=>validateWorkerTelemetry(bad),/Invalid bounded/);
  assert.equal(validateWorkerTelemetry({...healthy,loadPerCoreMilli:null}).loadPerCoreMilli,null);
});

test("optional telemetry heartbeat keeps legacy workers supported and fields private",t=>{
  const dir=fixture(t);
  const {token}=provisionWorker(dir,"worker-old",T);
  const before=readFileSync(ledger(dir),"utf8");
  heartbeatWorker(dir,"worker-old",T+1);
  assert.equal(inspectWorkerCapacity(dir,T+2).counts.unmeasured,1);
  const accepted=heartbeatWorker(dir,"worker-old",T+3,healthy);
  assert.equal(accepted.telemetryAccepted,true);
  const status=inspectWorkerCapacity(dir,T+4);
  assert.equal(status.counts.fresh,1);
  assert.equal(status.workers[0].telemetrySource,"authenticated-worker-self-report");
  assert.equal(status.workers[0].loadPerCoreMilli,200);
  assert.equal(JSON.stringify(status).includes(token),false);
  assert.equal(JSON.stringify(status).includes("tokenHash"),false);
  assert.ok(readFileSync(ledger(dir),"utf8").length>before.length);
  const logged=readFileSync(ledger(dir),"utf8");
  assert.throws(()=>heartbeatWorker(dir,"worker-old",T+2,healthy),/clock moved backwards/);
  assert.throws(()=>heartbeatWorker(dir,"worker-old",T+5,
    {...healthy,cmd:"id"}),/Invalid bounded/);
  assert.equal(readFileSync(ledger(dir),"utf8"),logged);
  assert.equal(workerAuth(dir,"worker-old",token),true);
});

test("fresh low RAM or high OS load prevents NEW claims but preserves queued jobs",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"pressured-worker",T);
  provisionWorker(dir,"healthy-worker",T);
  heartbeatWorker(dir,"pressured-worker",T+1,
    {...healthy,freeMemoryMiB:20});
  heartbeatWorker(dir,"healthy-worker",T+1,healthy);
  const queued=submitJob(dir,{type:"numeric_profile",samples:[3,5]},
    "phase22:memory",T+2);
  const first=claimJob(dir,"pressured-worker",T+3);
  assert.equal(first.job,null);
  assert.equal(listJobs(dir).length,1);
  assert.equal(listJobs(dir)[0].state,"pending");
  let report=inspectWorkerCapacity(dir,T+3);
  assert.equal(report.workers[0].capacityStatus,"memory-pressure");
  assert.equal(report.workers[0].eligibleForNewClaim,false);
  assert.equal(report.counts.pressure,1);
  const healthyClaim=claimJob(dir,"healthy-worker",T+4).job;
  assert.equal(healthyClaim.id,queued.job.id);
  const done=finishJob(dir,"healthy-worker",healthyClaim.id,healthyClaim.leaseId,
    healthyClaim.fence,executeWork(healthyClaim.spec),T+5);
  assert.equal(done.duplicate,false);
  heartbeatWorker(dir,"pressured-worker",T+6,
    {...healthy,loadPerCoreMilli:5000});
  report=inspectWorkerCapacity(dir,T+7);
  assert.equal(report.workers[0].capacityStatus,"load-pressure");
  const another=submitJob(dir,{type:"numeric_profile",samples:[7,9]},
    "phase22:load",T+8);
  assert.equal(claimJob(dir,"pressured-worker",T+9).job,null);
  assert.equal(listJobs(dir).find(j=>j.id===another.job.id).state,"pending");
});

test("active lease reconnect is returned even while reported capacity becomes pressured",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"sticky-worker",T);
  heartbeatWorker(dir,"sticky-worker",T+1,healthy);
  const source=submitJob(dir,{type:"text_analysis",text:"recover original lease"},
    "phase22:sticky",T+2);
  const lease=claimJob(dir,"sticky-worker",T+3).job;
  assert.equal(lease.id,source.job.id);
  heartbeatWorker(dir,"sticky-worker",T+4,
    {...healthy,freeMemoryMiB:8});
  const repeated=claimJob(dir,"sticky-worker",T+5).job;
  assert.equal(repeated.leaseId,lease.leaseId);
  assert.equal(repeated.fence,lease.fence);
  assert.equal(repeated.retry,true);
  finishJob(dir,"sticky-worker",lease.id,lease.leaseId,
    lease.fence,executeWork(lease.spec),T+6);
  const newOne=submitJob(dir,{type:"numeric_profile",samples:[1,3]},
    "phase22:next",T+7);
  assert.equal(claimJob(dir,"sticky-worker",T+8).job,null);
  assert.equal(listJobs(dir).find(j=>j.id===newOne.job.id).state,"pending");
});

test("stale and future-skewed telemetry is labeled unmeasured rather than deadlocking old workers",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"stale-worker",T);
  heartbeatWorker(dir,"stale-worker",T+1,
    {...healthy,freeMemoryMiB:2});
  const old=inspectWorkerCapacity(dir,T+CAPACITY_MAX_AGE_MS+2);
  assert.equal(old.workers[0].capacityStatus,"stale-telemetry");
  assert.equal(old.workers[0].eligibleForNewClaim,true);
  const job=submitJob(dir,{type:"numeric_profile",samples:[2,8]},
    "phase22:stale",T+2);
  const claim=claimJob(dir,"stale-worker",T+CAPACITY_MAX_AGE_MS+2).job;
  assert.equal(claim.id,job.job.id);
  const skewed=inspectWorkerCapacity(dir,T);
  assert.equal(skewed.workers[0].capacityStatus,"stale-telemetry");
});

test("persisted telemetry tampering rejects all ledger reads and is recoverable from original bytes",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-tamper",T);
  heartbeatWorker(dir,"worker-tamper",T+1,healthy);
  const src=readFileSync(ledger(dir),"utf8");
  for(const change of [
    data=>{data.workers[0].telemetry.freeMemoryMiB=99999},
    data=>{data.workers[0].telemetry.unknown="private"},
    data=>{data.workers[0].telemetry.receivedAt=T+999},
    data=>{data.workers[0].telemetry.platform="Solaris"},
  ]){
    const value=JSON.parse(src);change(value);
    writeFileSync(ledger(dir),JSON.stringify(value));
    assert.throws(()=>inspectWorkerCapacity(dir,T+2),/telemetry|capacity|bounded/i);
  }
  writeFileSync(ledger(dir),src);
  assert.equal(inspectWorkerCapacity(dir,T+2).counts.fresh,1);
});

test("a child coordinator process observes unchanged capacity state and claim policy",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-persist",T);
  heartbeatWorker(dir,"worker-persist",T+1,
    {...healthy,freeMemoryMiB:4});
  const job=submitJob(dir,{type:"numeric_profile",samples:[1,4]},
    "phase22:persist",T+2);
  const code=[
    'import {inspectWorkerCapacity,claimJob} from "./mesh-state.mjs";',
    'const dir=process.env.PHASE22_DIR;',
    'const snap=inspectWorkerCapacity(dir,1700000000003);',
    'const claim=claimJob(dir,"worker-persist",1700000000003);',
    'console.log(JSON.stringify({snap,claim}));',
  ].join("\n");
  const proc=spawnSync(process.execPath,["--input-type=module","-e",code],{
    cwd:new URL(".",import.meta.url),timeout:10000,
    env:{...process.env,PHASE22_DIR:dir},
  });
  assert.equal(proc.status,0,proc.stderr.toString());
  const result=JSON.parse(proc.stdout.toString());
  assert.equal(result.snap.workers[0].capacityStatus,"memory-pressure");
  assert.equal(result.claim.job,null);
  assert.equal(listJobs(dir)[0].id,job.job.id);
});

test("loopback API authenticates worker telemetry; invalid, spoofed and legacy heartbeats",async t=>{
  const dir=fixture(t);
  const created=provisionWorker(dir,"worker-http",T);
  const prior={...process.env};
  process.env.ELDRITCH_NATIVE_DATA=dir;
  process.env.ELDRITCH_NATIVE_HOST="127.0.0.1";
  process.env.ELDRITCH_NATIVE_PORT="0";
  process.env.ELDRITCH_NATIVE_WEB_MODE="0";
  delete process.env.PORT;
  process.env.ELDRITCH_NATIVE_TOKEN=randomBytes(32).toString("hex");
  let server;
  try {
    server=serve();
    await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port;
    const send=async (token,body)=>fetch(base+"/api/v1/mesh/heartbeat",{
      method:"POST",headers:{
        authorization:"Bearer "+token,
        "x-eldritch-worker-id":"worker-http",
        "content-type":"application/json",
      },body:JSON.stringify(body),
    });
    let result=await send(randomBytes(32).toString("hex"),{telemetry:healthy});
    assert.equal(result.status,401);
    assert.equal(inspectWorkerCapacity(dir).counts.unmeasured,1);
    result=await send(created.token,{telemetry:{...healthy,hostname:"secret"}});
    assert.equal(result.status,400);
    result=await send(created.token,{telemetry:healthy,arbitrary:"update"});
    assert.equal(result.status,400);
    result=await send(created.token,{});
    assert.equal(result.status,200);
    assert.equal((await result.json()).data.telemetryAccepted,false);
    result=await send(created.token,{telemetry:healthy});
    assert.equal(result.status,200);
    assert.equal((await result.json()).data.telemetryAccepted,true);
    assert.equal(inspectWorkerCapacity(dir).counts.fresh,1);
    const next=await fetch(base+"/api/v1/mesh/heartbeat",{
      method:"GET",headers:{authorization:"Bearer "+created.token,
      "x-eldritch-worker-id":"worker-http"},
    });
    assert.equal(next.status,405);
    // Real worker path uses telemetry under the existing worker credential.
    const worked=await workOnce({
      url:base,workerId:"worker-http",token:created.token,
      telemetry:healthy,
    });
    assert.equal(worked.claimed,false);
    assert.equal(inspectWorkerRouting(dir).workers.length,1);
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    process.env=prior;
  }
});

test("CLI capacity inspection is read-only",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"cli-capacity",T);
  heartbeatWorker(dir,"cli-capacity",T+1,healthy);
  const initial=readFileSync(ledger(dir),"utf8");
  const result=spawnSync(process.execPath,["host/cli.mjs","mesh","capacity"],{
    cwd:new URL("..",import.meta.url),timeout:10000,
    env:{...process.env,ELDRITCH_NATIVE_DATA:dir},
  });
  assert.equal(result.status,0,result.stderr.toString());
  const report=JSON.parse(result.stdout.toString());
  assert.equal(report.readOnly,true);
  assert.equal(report.workers[0].id,"cli-capacity");
  assert.equal(readFileSync(ledger(dir),"utf8"),initial);
});
