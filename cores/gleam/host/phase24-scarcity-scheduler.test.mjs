// Phase 24: safe local benchmarks, scarcity optimization, and crash resilience.
// Tests use disposable ledgers and do not contact external workers.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { executeWork } from "./mesh-work.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { runLocalWorkerBenchmark } from "./phase24-local-benchmark.mjs";
import {
  provisionWorker, heartbeatWorker, submitJob, claimJob, finishJob,
  sweepExpired, listJobs, configureWorkerRouting, inspectScarcityScheduler,
  previewScarcityForWorker, configureScarcityScheduler,
} from "./mesh-state.mjs";
const T=1_700_000_000_000;
const ACK="CONFIGURE_SCARCITY_AWARE_SCHEDULER";
const BENCH="RUN_LOCAL_DETERMINISTIC_WORK_BENCHMARK";
const healthy={schema:1,platform:"linux",logicalCores:4,totalMemoryMiB:4096,
  freeMemoryMiB:2048,loadPerCoreMilli:300};
const file=d=>join(d,"mesh-state.json");
function fixture(t){
  const d=mkdtempSync(join(tmpdir(),"eldritch-phase24-"));
  t.after(()=>rmSync(d,{recursive:true,force:true}));
  birth(d);
  return d;
}
function configure(d,scan=8,bypass=10000,enabled=true,at=T+1){
  changeInterlock(d,"paused","PAUSE_ELDRITCH");
  const p=configureScarcityScheduler(d,enabled,scan,bypass,ACK,at);
  changeInterlock(d,"running","RESUME_ELDRITCH");
  return p;
}
function work(d,type,key,now){
  const spec=type==="numeric_profile"?{type,samples:[3,5,7]}:
    {type,text:"bounded worker text job"};
  return submitJob(d,spec,key,now).job;
}

test("benchmark is gated, bounded, read-only and verifies deterministic results",()=>{
  assert.throws(()=>runLocalWorkerBenchmark("NO",5),/Explicit/);
  for(const n of [0,1,33,Infinity,NaN]) assert.throws(()=>
    runLocalWorkerBenchmark(BENCH,n),/2–32/);
  let now=0;
  const report=runLocalWorkerBenchmark(BENCH,4,()=>{now+=0.1;return now});
  assert.equal(report.measurements.length,2);
  assert.equal(report.readOnly,true);
  assert.equal(report.noPersistence,true);
  assert.equal(report.noSchedulingChange,true);
  assert.equal(report.noNetwork,true);
  assert.equal(report.unit,"microseconds");
  for(const row of report.measurements){
    assert.equal(row.iterations,4);
    assert.ok(row.medianMicroseconds>=0);
    assert.ok(row.p95Microseconds>=row.medianMicroseconds);
    assert.match(row.outputFingerprint,/^[a-f0-9]{64}$/);
  }
  const same=runLocalWorkerBenchmark(BENCH,4,()=>{now+=0.1;return now});
  assert.deepEqual(report.measurements.map(x=>x.outputFingerprint),
    same.measurements.map(x=>x.outputFingerprint));
});

test("legacy FIFO stays active until owner explicitly configures scheduler",t=>{
  const d=fixture(t);
  provisionWorker(d,"both-worker",T);
  provisionWorker(d,"numeric-worker",T);
  heartbeatWorker(d,"both-worker",T,healthy);
  heartbeatWorker(d,"numeric-worker",T,healthy);
  work(d,"numeric_profile","phase24:old",T+2);
  work(d,"text_analysis","phase24:new",T+3);
  const preview=previewScarcityForWorker(d,"both-worker",T+4);
  assert.equal(preview.policyEnabled,false);
  assert.equal(preview.changedSelection,false);
  assert.equal(preview.fifoJobId,preview.proposedJobId);
  assert.equal(claimJob(d,"both-worker",T+4).job.key,"phase24:old");
});

test("enabled scheduler routes scarcer jobs before broadly compatible FIFO jobs",t=>{
  const d=fixture(t);
  provisionWorker(d,"both-worker",T);
  provisionWorker(d,"numeric-worker",T);
  // An owner's capability restriction makes text require the first worker.
  changeInterlock(d,"paused","PAUSE_ELDRITCH");

  // This test uses a directly imported module below, not any shell/API.
  configureWorkerRouting(d,"numeric-worker","numeric",64,4096,
    "CONFIGURE_WORKER_ROUTING",T+1);
  configureScarcityScheduler(d,true,8,10000,ACK,T+2);
  changeInterlock(d,"running","RESUME_ELDRITCH");
  heartbeatWorker(d,"both-worker",T+3,healthy);
  heartbeatWorker(d,"numeric-worker",T+3,healthy);
  const broad=work(d,"numeric_profile","phase24:broad",T+4);
  const scarce=work(d,"text_analysis","phase24:scarce",T+5);
  const before=readFileSync(file(d),"utf8");
  const preview=previewScarcityForWorker(d,"both-worker",T+6);
  assert.equal(preview.changedSelection,true);
  assert.equal(preview.fifoJobId,broad.id);
  assert.equal(preview.proposedJobId,scarce.id);
  assert.equal(readFileSync(file(d),"utf8"),before);
  const selected=claimJob(d,"both-worker",T+6).job;
  assert.equal(selected.id,scarce.id);
  assert.equal(claimJob(d,"numeric-worker",T+7).job.id,broad.id);
});

test("bounded bypass preserves FIFO even if a rare task is continuously queued",t=>{
  const d=fixture(t);
  provisionWorker(d,"both-worker",T);
  provisionWorker(d,"numeric-worker",T);

  changeInterlock(d,"paused","PAUSE_ELDRITCH");
  configureWorkerRouting(d,"numeric-worker","numeric",64,4096,
    "CONFIGURE_WORKER_ROUTING",T+1);
  configureScarcityScheduler(d,true,8,4000,ACK,T+2);
  changeInterlock(d,"running","RESUME_ELDRITCH");
  heartbeatWorker(d,"both-worker",T+3,healthy);
  heartbeatWorker(d,"numeric-worker",T+3,healthy);
  const broad=work(d,"numeric_profile","phase24:aging",T+4);
  work(d,"text_analysis","phase24:latest",T+5);
  const selected=claimJob(d,"both-worker",T+4004).job;
  assert.equal(selected.id,broad.id);
});

test("a pressured or offline compatible peer does not create artificial scarcity",t=>{
  const d=fixture(t);
  provisionWorker(d,"both-worker",T);
  provisionWorker(d,"numeric-worker",T);

  changeInterlock(d,"paused","PAUSE_ELDRITCH");
  configureWorkerRouting(d,"numeric-worker","numeric",64,4096,
    "CONFIGURE_WORKER_ROUTING",T+1);
  configureScarcityScheduler(d,true,8,9000,ACK,T+2);
  changeInterlock(d,"running","RESUME_ELDRITCH");
  heartbeatWorker(d,"both-worker",T+3,healthy);
  heartbeatWorker(d,"numeric-worker",T+3,{...healthy,freeMemoryMiB:8});
  const broad=work(d,"numeric_profile","phase24:normal",T+4);
  work(d,"text_analysis","phase24:rare",T+5);
  assert.equal(claimJob(d,"both-worker",T+6).job.id,broad.id);
});

test("owner pause, acknowledgement, version monotonicity and limits are enforced",t=>{
  const d=fixture(t);
  provisionWorker(d,"worker-a",T);
  assert.throws(()=>configureScarcityScheduler(d,true,8,5000,ACK,T+2),/Pause/);
  changeInterlock(d,"paused","PAUSE_ELDRITCH");
  const baseline=readFileSync(file(d),"utf8");
  assert.throws(()=>configureScarcityScheduler(d,true,8,5000,"WRONG",T+2),/Explicit/);
  assert.throws(()=>configureScarcityScheduler(d,true,1,5000,ACK,T+2),/Invalid/);
  assert.throws(()=>configureScarcityScheduler(d,true,8,30001,ACK,T+2),/Invalid/);
  assert.equal(readFileSync(file(d),"utf8"),baseline);
  assert.equal(configureScarcityScheduler(d,true,8,5000,ACK,T+2).revision,1);
  assert.throws(()=>configureScarcityScheduler(d,false,8,0,ACK,T+2),/advance/);
  assert.equal(configureScarcityScheduler(d,false,8,0,ACK,T+3).revision,2);
  assert.equal(inspectScarcityScheduler(d,T+4).enabled,false);
});

test("audit or scheduler profile tampering fails closed without modifying work",t=>{
  const d=fixture(t);
  provisionWorker(d,"worker-a",T);
  configure(d);
  const original=readFileSync(file(d),"utf8");
  for(const change of [
    x=>{x.phase24Scheduler.scanLimit=99;},
    x=>{delete x.phase24Scheduler;},
    x=>{x.phase24Scheduler.revision=7;},
    x=>{x.phase24Scheduler.unknown="executable";},
    x=>{x.audit.at(-1).details.digest="0".repeat(64);},
  ]) {
    const row=JSON.parse(original);change(row);
    writeFileSync(file(d),JSON.stringify(row));
    assert.throws(()=>inspectScarcityScheduler(d,T+3),/Phase 24|audit|integrity|scheduler/i);
  }
  writeFileSync(file(d),original);
  assert.equal(inspectScarcityScheduler(d,T+3).enabled,true);
});

test("fresh Node process restores scheduler policy and respects original lease idempotency",t=>{
  const d=fixture(t);
  provisionWorker(d,"worker-a",T);
  configure(d);
  work(d,"numeric_profile","phase24:restart",T+3);
  const lease=claimJob(d,"worker-a",T+4).job;
  const child=spawnSync(process.execPath,["--input-type=module","-e",[
    'import {inspectScarcityScheduler,claimJob} from "./mesh-state.mjs";',
    'const d=process.env.PHASE24_DIR;',
    'const status=inspectScarcityScheduler(d,1700000000005);',
    'const claim=claimJob(d,"worker-a",1700000000005);',
    'console.log(JSON.stringify({status,claim}));',
  ].join("\n")],{
    cwd:new URL(".",import.meta.url),
    env:{...process.env,PHASE24_DIR:d},timeout:12000,
  });
  assert.equal(child.status,0,child.stderr.toString());
  const payload=JSON.parse(child.stdout.toString());
  assert.equal(payload.status.enabled,true);
  assert.equal(payload.claim.job.leaseId,lease.leaseId);
  assert.equal(listJobs(d).length,1);
});

test("expired process lease can be fenced and reclaimed with no duplicate job",t=>{
  const d=fixture(t);
  provisionWorker(d,"worker-a",T);
  provisionWorker(d,"worker-b",T);
  configure(d);
  work(d,"numeric_profile","phase24:crashed",T+3);
  const lease=claimJob(d,"worker-a",T+4).job;
  const expired=sweepExpired(d,T+61000);
  assert.equal(expired.expired,1);
  assert.equal(listJobs(d).length,1);
  const next=claimJob(d,"worker-b",T+64000).job;
  assert.equal(next.id,lease.id);
  assert.ok(next.fence>lease.fence);
  assert.throws(()=>finishJob(d,"worker-a",lease.id,
    lease.leaseId,lease.fence,executeWork(lease.spec),T+64001),
    /Stale|expired|unauthorized/);
  finishJob(d,"worker-b",next.id,next.leaseId,next.fence,
    executeWork(next.spec),T+64002);
  assert.equal(listJobs(d).length,1);
  assert.equal(listJobs(d)[0].state,"done");
});

test("CLI benchmark and scheduler status operate without deployments",t=>{
  const d=fixture(t);
  provisionWorker(d,"worker-a",T);
  const cli=args=>spawnSync(process.execPath,["host/cli.mjs","mesh",...args],{
    cwd:new URL("..",import.meta.url),timeout:12000,
    env:{...process.env,ELDRITCH_NATIVE_DATA:d},
  });
  const denied=cli(["benchmark","NO"]);
  assert.notEqual(denied.status,0);
  const bench=cli(["benchmark",BENCH,"4"]);
  assert.equal(bench.status,0,bench.stderr.toString());
  assert.equal(JSON.parse(bench.stdout.toString()).measurements.length,2);
  const before=readFileSync(file(d),"utf8");
  const status=cli(["scheduler","status"]);
  assert.equal(status.status,0,status.stderr.toString());
  assert.equal(JSON.parse(status.stdout.toString()).enabled,false);
  assert.equal(readFileSync(file(d),"utf8"),before);
  changeInterlock(d,"paused","PAUSE_ELDRITCH");
  const configured=cli(["scheduler","configure","enable","8","2000",ACK]);
  assert.equal(configured.status,0,configured.stderr.toString());
  const preview=cli(["scheduler","preview","worker-a"]);
  assert.equal(preview.status,0,preview.stderr.toString());
  assert.equal(JSON.parse(preview.stdout.toString()).dispatchPerformed,false);
});

