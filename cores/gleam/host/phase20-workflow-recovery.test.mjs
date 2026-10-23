// Phase 20: failure triage and scoped, owner-approved expired-lease recovery.
// All tests use disposable local ledgers. No new worker, network, or deployment.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { executeWork } from "./mesh-work.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  stageResultWorkflow, stepResultWorkflow, provisionWorker, claimJob,
  finishJob, failJob, cancelJob, listJobs, meshStatus,
  checkpointResultWorkflow, diagnoseResultWorkflow,
  recoverExpiredWorkflowLeases, workflowRecoveryHistory,
  inspectResultWorkflow,
} from "./mesh-state.mjs";
const T = 1_700_000_000_000;
const STAGE = "STAGE_VERIFIED_RESULT_WORKFLOW";
const STEP = "STEP_VERIFIED_RESULT_WORKFLOW";
const RECOVER = "RECOVER_EXPIRED_WORKFLOW_LEASES";
const plan = (id="phase20-primary") => ({ id, nodes: [
  { id:"root", type:"numeric_profile", input:{samples:[3,7,11,17]} },
  { id:"dependent", type:"numeric_profile", dependsOn:["root"],
    binding:{source:"root",fields:["min","max","mean"]} },
]});
const twoRoots = (id="phase20-roots") => ({id,nodes:[
  {id:"alpha",type:"numeric_profile",input:{samples:[2,4]}},
  {id:"beta",type:"numeric_profile",input:{samples:[5,8]}},
]});
const ledger = d => join(d,"mesh-state.json");
function fixture(t,raw=plan()){
  const dir=mkdtempSync(join(tmpdir(),"eldritch-phase20-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  birth(dir);
  stageResultWorkflow(dir,raw,STAGE,T);
  return dir;
}
function start(dir,id="phase20-primary",at=T+1){
  const dispatched=stepResultWorkflow(dir,id,STEP,4,at);
  assert.ok(dispatched.dispatched);
  return dispatched;
}
function claim(dir,id,now){
  const got=claimJob(dir,id,now).job;
  assert.ok(got);
  return got;
}
function complete(dir,worker,job,at){
  const got=claim(dir,worker,at);
  assert.equal(got.id,job.jobId);
  finishJob(dir,worker,got.id,got.leaseId,got.fence,
    executeWork(got.spec),at+1);
}
function child(dir,script,extra={}){
  return spawnSync(process.execPath,["--input-type=module","-e",script],{
    cwd:new URL(".",import.meta.url),timeout:15000,
    env:{...process.env,PHASE20_DIR:dir,...extra},
  });
}

test("pure diagnostics identify live and expired leases without leaking work or credentials",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  const dispatched=start(dir);
  const leased=claim(dir,"phase20-worker",T+2);
  const before=readFileSync(ledger(dir),"utf8");
  const live=diagnoseResultWorkflow(dir,plan().id,T+10);
  assert.equal(live.recovery.candidates.length,0);
  assert.equal(live.nodes.find(n=>n.id==="root").condition,"active-worker-lease");
  assert.equal(live.readOnly,true);
  assert.equal(live.executionPerformed,false);
  assert.equal(JSON.stringify(live).includes("samples"),false);
  assert.equal(JSON.stringify(live).includes("tokenHash"),false);
  const expired=diagnoseResultWorkflow(dir,plan().id,T+60003);
  assert.deepEqual(expired.recovery.candidates,["root"]);
  assert.equal(expired.nodes.find(n=>n.id==="root").fence,leased.fence);
  assert.equal(expired.recoveryAllowedNow,true);
  assert.equal(readFileSync(ledger(dir),"utf8"),before);
  assert.equal(listJobs(dir).length,1);
  assert.equal(dispatched.dispatched,1);
});

test("explicit scoped recovery fences expired receipt without creating or assigning jobs",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  const old=claim(dir,"phase20-worker",T+2);
  const earliest=T+60003;
  assert.throws(()=>recoverExpiredWorkflowLeases(dir,plan().id,"BAD",1,earliest),/Explicit/);
  assert.equal(recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+100).recovered,0);
  const result=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,earliest);
  assert.equal(result.recovered,1);
  assert.equal(result.deadLettered,0);
  assert.equal(result.newJobsCreated,0);
  assert.equal(result.noWorkerAssigned,true);
  assert.equal(result.jobs[0].oldFence,old.fence);
  assert.equal(result.jobs[0].newFence,old.fence+1);
  assert.equal(result.jobs[0].state,"pending");
  assert.equal(listJobs(dir).length,1);
  assert.equal(workflowRecoveryHistory(dir,plan().id).count,1);
  assert.equal(workflowRecoveryHistory(dir,plan().id).verified,true);
  assert.equal(recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,earliest+1).recovered,0);
  const recovered=claim(dir,"phase20-worker",earliest+4000);
  assert.equal(recovered.id,old.id);
  assert.equal(recovered.fence,old.fence+2);
  assert.notEqual(recovered.leaseId,old.leaseId);
  assert.throws(()=>finishJob(dir,"phase20-worker",old.id,old.leaseId,
    old.fence,executeWork(old.spec),earliest+4001),/Stale|unauthorized|expired/);
  finishJob(dir,"phase20-worker",recovered.id,recovered.leaseId,recovered.fence,
    executeWork(recovered.spec),earliest+4002);
  assert.equal(inspectResultWorkflow(dir,plan().id,earliest+4003).counts.done,1);
  const report=diagnoseResultWorkflow(dir,plan().id,earliest+4003);
  assert.deepEqual(report.recovery.candidates,[]);
  assert.equal(report.nodes.find(n=>n.id==="root").condition,"completed");
});

test("operator recovery is targeted: an unrelated expired workflow lease is unchanged",t=>{
  const dir=fixture(t);
  stageResultWorkflow(dir,plan("phase20-other"),STAGE,T+1);
  provisionWorker(dir,"phase20-worker",T);
  provisionWorker(dir,"phase20-other-worker",T);
  start(dir,plan().id,T+2);
  start(dir,"phase20-other",T+3);
  const first=claim(dir,"phase20-worker",T+4);
  const second=claim(dir,"phase20-other-worker",T+5);
  const result=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,4,T+60010);
  assert.equal(result.recovered,1);
  const jobs=listJobs(dir);
  assert.equal(jobs.find(j=>j.id===first.id).state,"pending");
  const untouched=jobs.find(j=>j.id===second.id);
  assert.equal(untouched.state,"leased");
  assert.equal(untouched.fence,second.fence);
  assert.equal(workflowRecoveryHistory(dir,"phase20-other").count,0);
});

test("bounded batch fences at most four expired leases and retains all audit receipts",t=>{
  const nodes=Array.from({length:6},(_,i)=>({
    id:"node"+i,type:"numeric_profile",input:{samples:[i,i+2]},
  }));
  const dir=fixture(t,{id:"phase20-many",nodes});
  const workers=[];
  for(let i=0;i<4;i++) {
    const id="worker-"+i;
    provisionWorker(dir,id,T);
    workers.push(id);
  }
  const first=start(dir,"phase20-many",T+1);
  assert.equal(first.dispatched,4);
  workers.forEach((id,i)=>claim(dir,id,T+2+i));
  assert.throws(()=>recoverExpiredWorkflowLeases(dir,"phase20-many",RECOVER,5,T+61000),/1–4/);
  const result=recoverExpiredWorkflowLeases(dir,"phase20-many",RECOVER,4,T+61000);
  assert.equal(result.recovered,4);
  assert.equal(workflowRecoveryHistory(dir,"phase20-many").entries[0].jobs.length,4);
  assert.equal(meshStatus(dir).counts.pending,4);
  assert.equal(listJobs(dir).length,4);
});

test("third expired attempt becomes dead letter; no fourth attempt can be invented",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  let current=claim(dir,"phase20-worker",T+2);
  failJob(dir,"phase20-worker",current.id,current.leaseId,current.fence,
    "simulated-error",T+3);
  current=claim(dir,"phase20-worker",T+5000);
  failJob(dir,"phase20-worker",current.id,current.leaseId,current.fence,
    "simulated-error",T+5001);
  current=claim(dir,"phase20-worker",T+15000);
  const result=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+76000);
  assert.equal(result.recovered,1);
  assert.equal(result.deadLettered,1);
  assert.equal(listJobs(dir)[0].state,"dead");
  assert.equal(listJobs(dir)[0].attempts,3);
  assert.equal(workflowRecoveryHistory(dir,plan().id).latest.deadLettered,1);
  const diagnostics=diagnoseResultWorkflow(dir,plan().id,T+76001);
  assert.ok(diagnostics.requiresOperatorReview.includes("root"));
  assert.ok(diagnostics.requiresOperatorReview.includes("dependent"));
  assert.equal(recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+76002).recovered,0);
  assert.equal(listJobs(dir).length,1);
});

test("paused and emergency states disallow recovery and leave the ledger unchanged",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  claim(dir,"phase20-worker",T+2);
  changeInterlock(dir,"paused","PAUSE_ELDRITCH");
  const copy=readFileSync(ledger(dir),"utf8");
  assert.throws(()=>recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,4,T+60003),/paused/);
  assert.equal(readFileSync(ledger(dir),"utf8"),copy);
  assert.equal(diagnoseResultWorkflow(dir,plan().id,T+60003).recoveryAllowedNow,false);
  changeInterlock(dir,"emergency","EMERGENCY_STOP_ELDRITCH");
  assert.throws(()=>recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,4,T+60003),/emergency/);
  assert.equal(workflowRecoveryHistory(dir,plan().id).count,0);
});

test("completed, cancelled and healthy work is never requeued by recovery",t=>{
  const dir=fixture(t,twoRoots());
  provisionWorker(dir,"phase20-worker",T);
  start(dir,"phase20-roots");
  const got=claim(dir,"phase20-worker",T+2);
  finishJob(dir,"phase20-worker",got.id,got.leaseId,got.fence,
    executeWork(got.spec),T+3);
  const another=listJobs(dir).find(j=>j.state==="pending");
  cancelJob(dir,another.id,T+4);
  const report=diagnoseResultWorkflow(dir,"phase20-roots",T+60005);
  assert.equal(report.recovery.candidates.length,0);
  assert.equal(recoverExpiredWorkflowLeases(dir,"phase20-roots",RECOVER,4,T+60005).recovered,0);
  assert.equal(meshStatus(dir).counts.done,1);
  assert.equal(meshStatus(dir).counts.cancelled,1);
});

test("receipt tampering, loss, forged node binding and audit unlinking fail closed",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  claim(dir,"phase20-worker",T+2);
  recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+60003);
  const path=ledger(dir),original=readFileSync(path,"utf8");
  for(const corrupt of [
    data=>{data.phase20RecoveryReceipts[0].hash="0".repeat(64)},
    data=>{data.phase20RecoveryReceipts[0].jobs[0].newFence=99},
    data=>{data.phase20RecoveryReceipts[0].jobs[0].nodeId="unknown"},
    data=>{delete data.phase20RecoveryReceipts},
    data=>{data.audit=data.audit.filter(e=>e.action!=="phase20-workflow-recover")},
  ]){
    const d=JSON.parse(original);corrupt(d);
    writeFileSync(path,JSON.stringify(d));
    assert.throws(()=>workflowRecoveryHistory(dir,plan().id),/Phase 20|chain|audit|ledger|mismatch/);
  }
  writeFileSync(path,original);
  assert.equal(workflowRecoveryHistory(dir,plan().id).count,1);
});

test("checkpoint evidence stays readable after recovery changes job fence",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  claim(dir,"phase20-worker",T+2);
  checkpointResultWorkflow(dir,plan().id,"CHECKPOINT_VERIFIED_WORKFLOW",T+3);
  const recovered=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+60003);
  assert.equal(recovered.recovered,1);
  assert.equal(workflowRecoveryHistory(dir,plan().id).count,1);
  const view=diagnoseResultWorkflow(dir,plan().id,T+60004);
  assert.ok(view.checkpoint);
  assert.equal(view.checkpoint.behindLatestDispatch,false);
});

test("separate Node process rereads durable recovery receipts and refuses duplicate fencing",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  claim(dir,"phase20-worker",T+2);
  const recovered=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+60003);
  const script=[
    'import {workflowRecoveryHistory,recoverExpiredWorkflowLeases,diagnoseResultWorkflow} from "./mesh-state.mjs";',
    'const d=process.env.PHASE20_DIR;',
    'const history=workflowRecoveryHistory(d,"phase20-primary");',
    'const repeat=recoverExpiredWorkflowLeases(d,"phase20-primary","RECOVER_EXPIRED_WORKFLOW_LEASES",4,1700000060004);',
    'const view=diagnoseResultWorkflow(d,"phase20-primary",1700000060004);',
    'console.log(JSON.stringify({history,repeat,view}));',
  ].join("\n");
  const run=child(dir,script);
  assert.equal(run.status,0,run.stderr.toString());
  const parsed=JSON.parse(run.stdout.toString());
  assert.equal(parsed.history.latest.hash,recovered.receiptHash);
  assert.equal(parsed.repeat.recovered,0);
  assert.equal(parsed.view.recovery.candidates.length,0);
  assert.equal(listJobs(dir).length,1);
});

for(const point of ["before","after"]){
  test("SIGKILL "+point+" recovery atomic rename preserves valid receipt and fence",t=>{
    const dir=fixture(t);
    provisionWorker(dir,"phase20-worker",T);
    start(dir);
    const receipt=claim(dir,"phase20-worker",T+2);
    const script=[
      'import fs from "node:fs";',
      'import {syncBuiltinESMExports} from "node:module";',
      'const rename=fs.renameSync;',
      'fs.renameSync=(a,b)=>{',
      ' if(String(b).endsWith("/mesh-state.json") && process.env.CRASH==="before") process.kill(process.pid,"SIGKILL");',
      ' rename(a,b);',
      ' if(String(b).endsWith("/mesh-state.json") && process.env.CRASH==="after") process.kill(process.pid,"SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const {recoverExpiredWorkflowLeases}=await import("./mesh-state.mjs");',
      'recoverExpiredWorkflowLeases(process.env.PHASE20_DIR,"phase20-primary",',
      '"RECOVER_EXPIRED_WORKFLOW_LEASES",1,1700000060003);',
    ].join("\n");
    const proc=child(dir,script,{CRASH:point});
    assert.equal(proc.signal,"SIGKILL",proc.stderr.toString());
    const expected=point==="before"?0:1;
    assert.equal(workflowRecoveryHistory(dir,plan().id).count,expected);
    assert.equal(listJobs(dir)[0].fence,receipt.fence+expected);
    const stale=new Date(Date.now()-31_000);
    utimesSync(join(dir,"runtime.lock"),stale,stale);
    const retry=recoverExpiredWorkflowLeases(dir,plan().id,RECOVER,1,T+60004);
    assert.equal(retry.recovered,expected?0:1);
    assert.equal(workflowRecoveryHistory(dir,plan().id).count,1);
  });
}

test("CLI diagnose, recover-expired and recoveries commands preserve operator intent",t=>{
  const dir=fixture(t);
  provisionWorker(dir,"phase20-worker",T);
  start(dir);
  claim(dir,"phase20-worker",T+2);
  const cli=args=>spawnSync(process.execPath,["host/cli.mjs","mesh","workflow",...args],{
    cwd:new URL("..",import.meta.url),env:{...process.env,ELDRITCH_NATIVE_DATA:dir},
    timeout:12000,
  });
  const diagnosis=cli(["diagnose",plan().id]);
  assert.equal(diagnosis.status,0,diagnosis.stderr.toString());
  assert.equal(JSON.parse(diagnosis.stdout.toString()).readOnly,true);
  const denied=cli(["recover-expired",plan().id,"WRONG","1"]);
  assert.notEqual(denied.status,0);
  // CLI defaults to real wall clock, which is later than this simulated lease.
  const repaired=cli(["recover-expired",plan().id,RECOVER,"1"]);
  assert.equal(repaired.status,0,repaired.stderr.toString());
  assert.equal(JSON.parse(repaired.stdout.toString()).recovered,1);
  const history=cli(["recoveries",plan().id]);
  assert.equal(history.status,0,history.stderr.toString());
  assert.equal(JSON.parse(history.stdout.toString()).count,1);
});
