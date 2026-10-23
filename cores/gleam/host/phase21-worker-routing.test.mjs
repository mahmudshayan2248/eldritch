// Phase 21: operator-controlled capability routing with durable, authorized workers.
// Disposable single-host tests only; no machine inventory probes or network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  provisionWorker, disableWorker, heartbeatWorker, submitJob, claimJob,
  finishJob, configureWorkerRouting, inspectWorkerRouting, listWorkers,
  listJobs,
} from "./mesh-state.mjs";

const T = 1_700_000_000_000;
const ACK = "CONFIGURE_WORKER_ROUTING";
const path = d => join(d, "mesh-state.json");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase21-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  birth(dir);
  return dir;
}
function pause(dir) { changeInterlock(dir, "paused", "PAUSE_ELDRITCH"); }
function resume(dir) { changeInterlock(dir, "running", "RESUME_ELDRITCH"); }

test("legacy workers retain both bounded capabilities and previous FIFO scheduling", t => {
  const dir = fixture(t);
  provisionWorker(dir,"legacy-worker",T);
  const first = submitJob(dir,{type:"text_analysis",text:"Oldest queue entry"}, "phase21:oldest",T+1);
  const second = submitJob(dir,{type:"numeric_profile",samples:[1,3,9]},"phase21:newest",T+2);
  const snapshot = inspectWorkerRouting(dir,T+3);
  assert.equal(snapshot.readOnly,true);
  assert.equal(snapshot.hardwareAutodiscovery,false);
  assert.equal(snapshot.counts.ready,2);
  assert.equal(snapshot.workers[0].routingSource,"legacy-default");
  assert.deepEqual(snapshot.workers[0].types,["numeric_profile","text_analysis"]);
  const claim = claimJob(dir,"legacy-worker",T+4).job;
  assert.equal(claim.id,first.job.id);
  assert.notEqual(claim.id,second.job.id);
  assert.equal(claimJob(dir,"legacy-worker",T+5).job.leaseId,claim.leaseId);
});

test("owner-provisioned numeric-only worker skips older incompatible text work", t => {
  const dir=fixture(t);
  provisionWorker(dir,"numeric-worker",T);
  provisionWorker(dir,"other-worker",T);
  pause(dir);
  const configured=configureWorkerRouting(dir,"numeric-worker","numeric",3,4096,ACK,T+1);
  assert.equal(configured.revision,1);
  assert.deepEqual(configured.types,["numeric_profile"]);
  resume(dir);
  const text=submitJob(dir,{type:"text_analysis",text:"Await another worker"},
    "phase21:text",T+2);
  const large=submitJob(dir,{type:"numeric_profile",samples:[1,2,3,4,5]},
    "phase21:large",T+3);
  const small=submitJob(dir,{type:"numeric_profile",samples:[4,8,12]},
    "phase21:small",T+4);
  const selected=claimJob(dir,"numeric-worker",T+5).job;
  assert.equal(selected.id,small.job.id);
  const verified=executeWork(selected.spec);
  finishJob(dir,"numeric-worker",selected.id,selected.leaseId,selected.fence,verified,T+6);
  assert.equal(claimJob(dir,"numeric-worker",T+7).job,null);
  const other=claimJob(dir,"other-worker",T+8).job;
  assert.equal(other.id,text.job.id);
  const report=inspectWorkerRouting(dir,T+9);
  assert.equal(report.counts.ready,1);
  assert.equal(report.counts.routable,0); // Other worker currently has an active lease.
  assert.equal(report.counts.temporarilyUnavailable,1);
  assert.equal(report.readyJobs[0].id,large.job.id);
  assert.equal(report.readyJobs[0].eligibleEnabledWorkers,1);
  assert.equal(listWorkers(dir).length,2);
});

test("text byte capacity counts UTF-8 bytes instead of JavaScript characters", t => {
  const dir=fixture(t);
  provisionWorker(dir,"tiny-text-worker",T);
  pause(dir);
  configureWorkerRouting(dir,"tiny-text-worker","text",64,5,ACK,T+1);
  resume(dir);
  const wide=submitJob(dir,{type:"text_analysis",text:"ééé"},
    "phase21:wide",T+2);
  const ascii=submitJob(dir,{type:"text_analysis",text:"hello"},
    "phase21:ascii",T+3);
  const numeric=submitJob(dir,{type:"numeric_profile",samples:[2,5]},
    "phase21:number",T+4);
  const picked=claimJob(dir,"tiny-text-worker",T+5).job;
  assert.equal(picked.id,ascii.job.id);
  const fallback=inspectWorkerRouting(dir,T+6);
  assert.equal(fallback.counts.incompatible,2);
  assert.equal(fallback.readyJobs.find(j=>j.id===wide.job.id).status,
    "no-compatible-enabled-worker");
  assert.equal(fallback.readyJobs.find(j=>j.id===numeric.job.id).status,
    "no-compatible-enabled-worker");
});

test("configuration requires operator pause, explicit approval, bounded limits, and monotonic revisions", t => {
  const dir=fixture(t);
  provisionWorker(dir,"configured-worker",T);
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","text",10,100,ACK,T+1),/Pause/);
  pause(dir);
  const before=readFileSync(path(dir),"utf8");
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","numeric",10,100,"WRONG",T+1),/Explicit/);
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","shell",10,100,ACK,T+1),/requires/);
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","both",1,100,ACK,T+1),/requires/);
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","both",10,5000,ACK,T+1),/requires/);
  assert.equal(readFileSync(path(dir),"utf8"),before);
  const first=configureWorkerRouting(dir,"configured-worker","numeric",5,4096,ACK,T+1);
  assert.equal(first.revision,1);
  assert.throws(()=>configureWorkerRouting(dir,"configured-worker","both",64,4096,ACK,T+1),/increase/);
  const second=configureWorkerRouting(dir,"configured-worker","both",64,4096,ACK,T+2);
  assert.equal(second.revision,2);
  assert.deepEqual(second.types,["numeric_profile","text_analysis"]);
  assert.equal(inspectWorkerRouting(dir,T+3).workers[0].revision,2);
});

test("an active lease cannot be invalidated by changing a worker's profile", t => {
  const dir=fixture(t);
  provisionWorker(dir,"live-worker",T);
  submitJob(dir,{type:"text_analysis",text:"Already assigned"},"phase21:lease",T+1);
  const job=claimJob(dir,"live-worker",T+2).job;
  pause(dir);
  assert.throws(()=>configureWorkerRouting(dir,"live-worker","numeric",64,4096,ACK,T+3),
    /active worker lease/);
  assert.equal(inspectWorkerRouting(dir,T+4).workers[0].routingSource,"legacy-default");
  assert.equal(listJobs(dir)[0].lease.fence,job.fence);
});

test("disabled workers are not considered compatible eligible routing targets", t => {
  const dir=fixture(t);
  provisionWorker(dir,"only-worker",T);
  const queued=submitJob(dir,{type:"numeric_profile",samples:[1,2]},
    "phase21:disabled",T+1);
  disableWorker(dir,"only-worker",T+2);
  const state=inspectWorkerRouting(dir,T+3);
  assert.equal(state.counts.ready,1);
  assert.equal(state.counts.incompatible,1);
  assert.equal(state.readyJobs[0].id,queued.job.id);
  assert.equal(state.readyJobs[0].eligibleEnabledWorkers,0);
  assert.throws(()=>claimJob(dir,"only-worker",T+4),/disabled/);
});

test("routing inventory diagnoses offline, online and occupied compatible workers read-only", t => {
  const dir=fixture(t);
  provisionWorker(dir,"online-worker",T);
  provisionWorker(dir,"offline-worker",T);
  submitJob(dir,{type:"numeric_profile",samples:[1,4]},
    "phase21:queue",T+1);
  const before=readFileSync(path(dir),"utf8");
  const first=inspectWorkerRouting(dir,T+2);
  assert.equal(first.counts.temporarilyUnavailable,1);
  assert.equal(first.workers.filter(w=>w.online).length,0);
  assert.equal(readFileSync(path(dir),"utf8"),before);
  heartbeatWorker(dir,"online-worker",T+3);
  const online=inspectWorkerRouting(dir,T+4);
  assert.equal(online.counts.routable,1);
  assert.equal(online.workers.find(w=>w.id==="online-worker").availableForClaim,true);
  claimJob(dir,"online-worker",T+5);
  const occupied=inspectWorkerRouting(dir,T+6);
  assert.equal(occupied.workers.find(w=>w.id==="online-worker").occupied,true);
  assert.equal(occupied.workers.find(w=>w.id==="offline-worker").online,false);
});

test("worker profile and audit-anchor tampering fail closed without changing keys", t => {
  const dir=fixture(t);
  const provision=provisionWorker(dir,"profile-worker",T);
  pause(dir);
  configureWorkerRouting(dir,"profile-worker","text",5,128,ACK,T+1);
  const file=path(dir), before=readFileSync(file,"utf8");
  const profile=inspectWorkerRouting(dir,T+2);
  assert.equal(profile.workers[0].maxTextBytes,128);
  assert.equal(JSON.stringify(profile).includes(provision.token),false);
  assert.equal(JSON.stringify(profile).includes("tokenHash"),false);
  for(const mutate of [
    d=>{d.workers[0].routing.maxSamples=64;},
    d=>{delete d.workers[0].routing;},
    d=>{d.workers[0].routing.types=["text_analysis","numeric_profile"];},
    d=>{d.audit.at(-1).details.profileDigest="0".repeat(64);},
    d=>{d.workers[0].routing.extra="untrusted";},
  ]) {
    const changed=JSON.parse(before);mutate(changed);
    writeFileSync(file,JSON.stringify(changed));
    assert.throws(()=>inspectWorkerRouting(dir,T+2),/routing|audit|integrity|chain/i);
  }
  writeFileSync(file,before);
  assert.equal(inspectWorkerRouting(dir,T+2).workers[0].revision,1);
});

test("fresh process loads persistent owner-approved routing with unchanged ID and job", t => {
  const dir=fixture(t);
  provisionWorker(dir,"remote-worker",T);
  pause(dir);
  configureWorkerRouting(dir,"remote-worker","numeric",3,4096,ACK,T+1);
  resume(dir);
  submitJob(dir,{type:"text_analysis",text:"not allowed"},"phase21:hold",T+2);
  const wanted=submitJob(dir,{type:"numeric_profile",samples:[2,4,6]},
    "phase21:allowed",T+3);
  const child=spawnSync(process.execPath,["--input-type=module","-e",[
    'import {inspectWorkerRouting,claimJob} from "./mesh-state.mjs";',
    'const d=process.env.PHASE21_DATA;',
    'const report=inspectWorkerRouting(d,1700000000004);',
    'const claim=claimJob(d,"remote-worker",1700000000005);',
    'console.log(JSON.stringify({report,claim}));',
  ].join("\n")],{
    cwd:new URL(".",import.meta.url),timeout:12000,
    env:{...process.env,PHASE21_DATA:dir},
  });
  assert.equal(child.status,0,child.stderr.toString());
  const result=JSON.parse(child.stdout.toString());
  assert.equal(result.report.workers[0].routingSource,"owner-configured");
  assert.equal(result.claim.job.id,wanted.job.id);
  assert.equal(listJobs(dir).length,2);
});

test("CLI routing status and configure work only with explicit operator consent", t => {
  const dir=fixture(t);
  provisionWorker(dir,"cli-worker",T);
  const cli=args=>spawnSync(process.execPath,["host/cli.mjs","mesh","routing",...args],{
    cwd:new URL("..",import.meta.url),timeout:12000,
    env:{...process.env,ELDRITCH_NATIVE_DATA:dir},
  });
  const baseline=cli(["status"]);
  assert.equal(baseline.status,0,baseline.stderr.toString());
  assert.equal(JSON.parse(baseline.stdout.toString()).workers.length,1);
  pause(dir);
  const wrong=cli(["configure","cli-worker","numeric","8","100","WRONG"]);
  assert.notEqual(wrong.status,0);
  const configured=cli(["configure","cli-worker","numeric","8","100",ACK]);
  assert.equal(configured.status,0,configured.stderr.toString());
  assert.equal(JSON.parse(configured.stdout.toString()).configured,true);
  const after=cli(["status"]);
  assert.equal(after.status,0,after.stderr.toString());
  assert.deepEqual(JSON.parse(after.stdout.toString()).workers[0].types,
    ["numeric_profile"]);
});
