// Phase 23: opt-in fair claim distribution and bounded heartbeat retries.
// All ledger tests are local and use disposable directories only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import { workOnce } from "./worker.mjs";
import {
  reliableHeartbeat, retryableHeartbeatError, MAX_HEARTBEAT_ATTEMPTS,
} from "./phase23-heartbeat-reliability.mjs";
import {
  provisionWorker, heartbeatWorker, submitJob, claimJob,
  finishJob, listJobs, configureWorkerDistribution,
  inspectWorkerDistribution,
} from "./mesh-state.mjs";

const T=1_700_000_000_000;
const ACK="CONFIGURE_BOUNDED_WORKER_DISTRIBUTION";
const healthy={schema:1,platform:"linux",logicalCores:4,totalMemoryMiB:4096,
  freeMemoryMiB:3072,loadPerCoreMilli:200};
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"eldritch-phase23-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  birth(dir);
  return dir;
}
function paused(dir) {changeInterlock(dir,"paused","PAUSE_ELDRITCH");}
function running(dir) {changeInterlock(dir,"running","RESUME_ELDRITCH");}
function approved(dir,maxAhead=1,grace=5000) {
  paused(dir);
  const configured=configureWorkerDistribution(dir,true,maxAhead,grace,ACK,T+2);
  running(dir);
  return configured;
}
function completed(dir,worker,leased,at) {
  return finishJob(dir,worker,leased.id,leased.leaseId,leased.fence,
    executeWork(leased.spec),at).job;
}
function work(dir,key,at,samples=[1,3,5]) {
  return submitJob(dir,{type:"numeric_profile",samples},key,at).job;
}
function snapshot(dir) {return readFileSync(join(dir,"mesh-state.json"),"utf8");}

test("default-disabled policy preserves original pull-claim order and lease fencing",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  const first=work(dir,"phase23:first",T+1);
  work(dir,"phase23:second",T+2);
  const read=inspectWorkerDistribution(dir,T+3);
  assert.equal(read.balancingEnabled,false);
  assert.equal(read.readOnly,true);
  const got=claimJob(dir,"worker-a",T+3).job;
  assert.equal(got.id,first.id);
  assert.equal(claimJob(dir,"worker-a",T+4).job.leaseId,got.leaseId);
  assert.equal(inspectWorkerDistribution(dir,T+5).workers[0].claimsSincePhase23,0);
});

test("enabled fairness briefly prefers another compatible idle worker without reserving a job",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  provisionWorker(dir,"worker-b",T);
  heartbeatWorker(dir,"worker-a",T+1,healthy);
  heartbeatWorker(dir,"worker-b",T+1,healthy);
  const config=approved(dir);
  assert.equal(config.enabled,true);
  const first=work(dir,"phase23:first",T+3);
  const second=work(dir,"phase23:second",T+4);
  const third=work(dir,"phase23:third",T+5);
  const initial=claimJob(dir,"worker-a",T+4).job;
  assert.equal(initial.id,first.id);
  assert.equal(completed(dir,"worker-a",initial,T+5).state,"done");
  const deferred=claimJob(dir,"worker-a",T+6);
  assert.equal(deferred.job,null);
  assert.equal(deferred.reason,"prefer-idle-capable-worker");
  assert.ok(deferred.retryAfterMs>0);
  assert.equal(listJobs(dir).filter(j=>j.state==="pending").length,2);
  const peer=claimJob(dir,"worker-b",T+7).job;
  assert.equal(peer.id,second.id);
  completed(dir,"worker-b",peer,T+8);
  const next=claimJob(dir,"worker-a",T+9).job;
  assert.equal(next.id,third.id);
  assert.equal(inspectWorkerDistribution(dir,T+10).workers.find(w=>w.id==="worker-a")
    .claimsSincePhase23,2);
  assert.equal(inspectWorkerDistribution(dir,T+10).workers.find(w=>w.id==="worker-b")
    .claimsSincePhase23,1);
});

test("bounded grace guarantees that a polled older compatible job is not reserved forever",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  provisionWorker(dir,"worker-b",T);
  heartbeatWorker(dir,"worker-a",T+1,healthy);
  heartbeatWorker(dir,"worker-b",T+1,healthy);
  approved(dir,1,4000);
  const first=work(dir,"phase23:old",T+3);
  work(dir,"phase23:later",T+4);
  const claim=claimJob(dir,"worker-a",T+4).job;
  assert.equal(claim.id,first.id);
  completed(dir,"worker-a",claim,T+5);
  assert.equal(claimJob(dir,"worker-a",T+6).job,null);
  const after=claimJob(dir,"worker-a",T+4005).job;
  assert.ok(after);
  assert.equal(after.key,"phase23:later");
});

test("offline or pressured peers never cause claim starvation",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  provisionWorker(dir,"worker-b",T);
  heartbeatWorker(dir,"worker-a",T+1,healthy);
  heartbeatWorker(dir,"worker-b",T+1,
    {...healthy,freeMemoryMiB:8});
  approved(dir,1,10000);
  work(dir,"phase23:p1",T+3);
  work(dir,"phase23:p2",T+3);
  const first=claimJob(dir,"worker-a",T+4).job;
  completed(dir,"worker-a",first,T+5);
  const another=claimJob(dir,"worker-a",T+6).job;
  assert.ok(another);
  completed(dir,"worker-a",another,T+7);
  // A previously healthy compatible worker eventually stops heartbeating.
  heartbeatWorker(dir,"worker-b",T+10,healthy);
  work(dir,"phase23:p3",T+90_200);
  const recovered=claimJob(dir,"worker-a",T+90_201).job;
  assert.ok(recovered);
});

test("owner must pause before setting policy; disable restores legacy admission",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  assert.throws(()=>configureWorkerDistribution(dir,true,1,1000,ACK,T+1),/Pause/);
  paused(dir);
  const baseline=snapshot(dir);
  assert.throws(()=>configureWorkerDistribution(dir,true,1,1000,"BAD",T+1),/Explicit/);
  assert.throws(()=>configureWorkerDistribution(dir,true,0,1000,ACK,T+1),/Invalid/);
  assert.throws(()=>configureWorkerDistribution(dir,true,1,30001,ACK,T+1),/Invalid/);
  assert.equal(snapshot(dir),baseline);
  const configured=configureWorkerDistribution(dir,true,1,1000,ACK,T+1);
  assert.equal(configured.revision,1);
  assert.throws(()=>configureWorkerDistribution(dir,false,1,0,ACK,T+1),/increase/);
  const off=configureWorkerDistribution(dir,false,1,0,ACK,T+2);
  assert.equal(off.revision,2);
  assert.equal(inspectWorkerDistribution(dir,T+3).balancingEnabled,false);
  running(dir);
  work(dir,"phase23:legacy-again",T+4);
  assert.ok(claimJob(dir,"worker-a",T+5).job);
});

test("corrupt policy metadata or missing audit anchor fails closed",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  approved(dir);
  const original=snapshot(dir);
  for(const change of [
    d=>{d.phase23Distribution.maxAhead=99;},
    d=>{delete d.phase23Distribution;},
    d=>{d.phase23Distribution.revision=5;},
    d=>{d.phase23Distribution.extra="payload";},
    d=>{d.audit.at(-1).details.digest="0".repeat(64);},
  ]) {
    const bad=JSON.parse(original);change(bad);
    writeFileSync(join(dir,"mesh-state.json"),JSON.stringify(bad));
    assert.throws(()=>inspectWorkerDistribution(dir,T+3),/distribution|audit|integrity/i);
  }
  writeFileSync(join(dir,"mesh-state.json"),original);
  assert.equal(inspectWorkerDistribution(dir,T+3).balancingEnabled,true);
});

test("fresh Node process recovers policy and durable per-worker dispatch count",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"worker-a",T);
  approved(dir);
  work(dir,"phase23:restart",T+3);
  const original=claimJob(dir,"worker-a",T+4).job;
  const code=[
    'import {inspectWorkerDistribution,claimJob} from "./mesh-state.mjs";',
    'const d=process.env.PHASE23_DIR;',
    'const before=inspectWorkerDistribution(d,1700000000005);',
    'const repeat=claimJob(d,"worker-a",1700000000005);',
    'console.log(JSON.stringify({before,repeat}));',
  ].join("\n");
  const child=spawnSync(process.execPath,["--input-type=module","-e",code],{
    cwd:new URL(".",import.meta.url),timeout:12000,
    env:{...process.env,PHASE23_DIR:dir},
  });
  assert.equal(child.status,0,child.stderr.toString());
  const result=JSON.parse(child.stdout.toString());
  assert.equal(result.before.balancingEnabled,true);
  assert.equal(result.before.workers[0].claimsSincePhase23,1);
  assert.equal(result.repeat.job.leaseId,original.leaseId);
});

test("idempotent heartbeat retries exactly the same sample on ambiguous transport errors",async()=>{
  const payload={schema:1,platform:"linux",logicalCores:4,
    totalMemoryMiB:4096,freeMemoryMiB:2048,loadPerCoreMilli:200};
  const samples=[],waits=[];
  const out=await reliableHeartbeat(async body=>{
    samples.push(body);
    if(samples.length<3) throw new TypeError("connection reset");
    return {accepted:true};
  },payload,async ms=>{waits.push(ms)});
  assert.equal(out.accepted,true);
  assert.equal(samples.length,MAX_HEARTBEAT_ATTEMPTS);
  assert.deepEqual(waits,[75,150]);
  samples.forEach(row=>assert.deepEqual(row,{telemetry:payload}));
  assert.equal(retryableHeartbeatError(new SyntaxError("bad payload")),false);
});

test("authentication failures and repeated transport failures fail closed with fixed attempt cap",async()=>{
  let denied=0;
  await assert.rejects(()=>reliableHeartbeat(async ()=>{
    denied++;
    throw Error("Coordinator heartbeat rejected operation (401)");
  },healthy,async()=>{}),/401/);
  assert.equal(denied,1);
  let transient=0;
  await assert.rejects(()=>reliableHeartbeat(async ()=>{
    transient++;
    throw new TypeError("network gone");
  },healthy,async()=>{}),/network gone/);
  assert.equal(transient,MAX_HEARTBEAT_ATTEMPTS);
});

test("worker workOnce does not duplicate claim after a lost heartbeat response",async()=>{
  const credential="a".repeat(64);
  const requests=[],sample={...healthy};
  const fake=async (url,options)=>{
    const kind=new URL(url).pathname.split("/").at(-1);
    requests.push({kind,payload:JSON.parse(options.body)});
    if(kind==="heartbeat" && requests.filter(x=>x.kind==="heartbeat").length===1) {
      throw new TypeError("response lost after server applied heartbeat");
    }
    const data=kind==="heartbeat" ? {workerId:"test-worker",coordinatorMs:T} :
      {job:null,coordinatorMs:T};
    return new Response(JSON.stringify({data}),{status:200});
  };
  const out=await workOnce({
    url:"http://127.0.0.1:3333",workerId:"test-worker",
    token:credential,telemetry:sample,
    fetchImpl:fake,heartbeatWait:async()=>{},
  });
  assert.equal(out.claimed,false);
  assert.deepEqual(requests.map(x=>x.kind),["heartbeat","heartbeat","claim"]);
  assert.deepEqual(requests[0].payload,requests[1].payload);
});

test("CLI exposes read-only distribution status and acknowledged paused-only configuration",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"cli-worker",T);
  const cli=args=>spawnSync(process.execPath,["host/cli.mjs","mesh","distribution",...args],{
    cwd:new URL("..",import.meta.url),timeout:12000,
    env:{...process.env,ELDRITCH_NATIVE_DATA:dir},
  });
  const status=cli(["status"]);
  assert.equal(status.status,0,status.stderr.toString());
  assert.equal(JSON.parse(status.stdout.toString()).balancingEnabled,false);
  paused(dir);
  const bad=cli(["configure","enable","1","4000","INVALID"]);
  assert.notEqual(bad.status,0);
  const ok=cli(["configure","enable","1","4000",ACK]);
  assert.equal(ok.status,0,ok.stderr.toString());
  assert.equal(JSON.parse(ok.stdout.toString()).configured,true);
  const checked=cli(["status"]);
  assert.equal(checked.status,0,checked.stderr.toString());
  assert.equal(JSON.parse(checked.stdout.toString()).policy.graceMs,4000);
});
