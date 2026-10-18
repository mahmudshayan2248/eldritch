// Phase 17: durable owner-approved DAG to strictly allowlisted mesh handoff.
// Tests use disposable single-host ledgers and no remote/deployed workers.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { executeWork } from "./mesh-work.mjs";
import {
  dryRunTaskPlan, stageTaskPlan, inspectTaskPlan, listTaskPlans,
  dispatchTaskPlan, provisionWorker, claimJob, finishJob,
  cancelJob, listJobs, meshStatus, archiveTerminalJobs,
} from "./mesh-state.mjs";
import { changeInterlock } from "./resilience-state.mjs";
const T=1_700_000_000_000;
const STAGE="STAGE_APPROVED_MESH_PLAN";
const DISPATCH="DISPATCH_APPROVED_MESH_PLAN";
const plan=(id="phase17-demo")=>({id,nodes:[
  {id:"profile",type:"numeric_profile",input:{samples:[1,3,5,7]}},
  {id:"summary",type:"text_analysis",input:{text:"Owner approved bounded analysis"},
    dependsOn:["profile"]},
  {id:"report",type:"numeric_profile",input:{samples:[11,13,17]},
    dependsOn:["summary"]},
]});
function fixture(t) {
 const dir=mkdtempSync(join(tmpdir(),"eldritch-phase17-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 birth(dir);
 return dir;
}
function completed(dir,worker,job,now){
 const claimed=claimJob(dir,worker,now).job;
 assert.ok(claimed);
 assert.equal(claimed.id,job.jobId);
 assert.equal(finishJob(dir,worker,claimed.id,claimed.leaseId,
   claimed.fence,executeWork(claimed.spec),now+1).duplicate,false);
 return claimed;
}
test("dry run is deterministic, does not initialize identity or ledger, and reveals no work inputs",t=>{
 const dir=mkdtempSync(join(tmpdir(),"eldritch-phase17-dry-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a=dryRunTaskPlan(plan());
 const b=dryRunTaskPlan({id:"phase17-demo",nodes:[...plan().nodes].reverse()});
 assert.deepEqual(a,b);
 assert.equal(a.nodes.length,3);
 assert.deepEqual(a.waves,[["profile"],["summary"],["report"]]);
 assert.equal(a.readOnly,true);
 assert.equal(a.staged,false);
 assert.equal(JSON.stringify(a).includes("Owner approved bounded analysis"),false);
 assert.throws(()=>inspectTaskPlan(dir,"phase17-demo"),/ENOENT|identity|Unknown/);
 assert.throws(()=>stageTaskPlan(dir,plan(),STAGE,T),/ENOENT|identity/);
});
test("unsupported shell/network/model tasks, forged input type, limits and approvals fail closed",t=>{
 const dir=fixture(t);
 for(const bad of [
  {id:"bad-shell",nodes:[{id:"run",type:"shell",input:{command:"whoami"}}]},
  {id:"bad-fetch",nodes:[{id:"fetch",type:"memory_search",input:{query:"https://example.com"}}]},
  {id:"bad-model",nodes:[{id:"model",type:"local_inference",input:{prompt:"hello"}}]},
  {id:"bad-retry",nodes:[{id:"retry",type:"numeric_profile",retries:1,input:{samples:[1,2]}}]},
  {id:"bad-input",nodes:[{id:"input",type:"numeric_profile",input:{samples:[1,2],type:"text_analysis"}}]},
  {id:"bad-cycle",nodes:[
    {id:"left",type:"numeric_profile",dependsOn:["right"],input:{samples:[1,2]}},
    {id:"right",type:"numeric_profile",dependsOn:["left"],input:{samples:[1,2]}}],
  },
  {id:"bad-count",nodes:Array.from({length:33},(_,i)=>({
    id:"task"+i,type:"numeric_profile",input:{samples:[1,2]}}))},
 ])assert.throws(()=>dryRunTaskPlan(bad));
 assert.throws(()=>stageTaskPlan(dir,plan(),"BAD_ACK",T),/Explicit/);
 assert.throws(()=>dispatchTaskPlan(dir,"phase17-demo","BAD_ACK",2,T),/Explicit/);
 assert.equal(listTaskPlans(dir).plans.length,0);
});
test("stage is idempotent, content is immutable, and no jobs are created by staging",t=>{
 const dir=fixture(t);
 const first=stageTaskPlan(dir,plan(),STAGE,T);
 assert.equal(first.duplicate,false);
 assert.equal(stageTaskPlan(dir,plan(),STAGE,T+1).duplicate,true);
 const changes=plan();changes.nodes[0].input.samples=[10,20];
 assert.throws(()=>stageTaskPlan(dir,changes,STAGE,T+2),/different content/);
 assert.equal(meshStatus(dir).counts.pending,0);
 const list=listTaskPlans(dir,T);
 assert.equal(list.plans.length,1);
 assert.equal(list.plans[0].counts.ready,1);
 assert.equal(list.plans[0].counts.waiting,2);
});
test("dependent nodes are dispatched only after verified mesh completion",t=>{
 const dir=fixture(t);
 provisionWorker(dir,"phase17-worker",T);
 stageTaskPlan(dir,plan(),STAGE,T);
 const before=inspectTaskPlan(dir,"phase17-demo",T);
 assert.equal(before.nodes.find(n=>n.id==="profile").state,"ready");
 assert.equal(before.nodes.find(n=>n.id==="summary").state,"waiting");
 const first=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+1);
 assert.equal(first.dispatched,1);
 assert.equal(first.jobs[0].nodeId,"profile");
 assert.equal(dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+2).dispatched,0);
 completed(dir,"phase17-worker",first.jobs[0],T+3);
 const next=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+5);
 assert.equal(next.dispatched,1);
 assert.equal(next.jobs[0].nodeId,"summary");
 completed(dir,"phase17-worker",next.jobs[0],T+6);
 const third=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+8);
 assert.equal(third.dispatched,1);
 assert.equal(third.jobs[0].nodeId,"report");
 completed(dir,"phase17-worker",third.jobs[0],T+9);
 const result=inspectTaskPlan(dir,"phase17-demo",T+11);
 assert.equal(result.counts.done,3);
 assert.equal(result.ticks,3);
 assert.equal(meshStatus(dir).counts.done,3);
 assert.equal(listJobs(dir).length,3);
 assert.equal(dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+12).dispatched,0);
});
test("operator pause or emergency prevents stage and dispatch, without partial writes",t=>{
 const dir=fixture(t);
 stageTaskPlan(dir,plan(),STAGE,T);
 changeInterlock(dir,"paused","PAUSE_ELDRITCH");
 const ledger=readFileSync(join(dir,"mesh-state.json"),"utf8");
 assert.throws(()=>dispatchTaskPlan(dir,"phase17-demo",DISPATCH,2,T+1),/paused/);
 assert.throws(()=>stageTaskPlan(dir,plan("phase17-extra"),STAGE,T+1),/paused/);
 assert.equal(readFileSync(join(dir,"mesh-state.json"),"utf8"),ledger);
 changeInterlock(dir,"emergency","EMERGENCY_STOP_ELDRITCH");
 assert.throws(()=>dispatchTaskPlan(dir,"phase17-demo",DISPATCH,2,T+2),/emergency/);
 assert.equal(inspectTaskPlan(dir,"phase17-demo",T+2).counts.ready,1);
});
test("cancelling a predecessor transits block state without launching downstream nodes",t=>{
 const dir=fixture(t);
 stageTaskPlan(dir,plan(),STAGE,T);
 const first=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,2,T+1);
 cancelJob(dir,first.jobs[0].jobId,T+2);
 const view=inspectTaskPlan(dir,"phase17-demo",T+3);
 assert.equal(view.counts.cancelled,1);
 assert.equal(view.counts.blocked,2);
 assert.equal(dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+4).dispatched,0);
});
test("multiple independent roots form one bounded atomic dispatch batch",t=>{
 const dir=fixture(t);
 const spec={id:"phase17-batch",nodes:Array.from({length:10},(_,i)=>({
  id:"node"+i,type:"numeric_profile",input:{samples:[i,i+1]}}))};
 stageTaskPlan(dir,spec,STAGE,T);
 const first=dispatchTaskPlan(dir,spec.id,DISPATCH,8,T+1);
 assert.equal(first.dispatched,8);
 assert.equal(inspectTaskPlan(dir,spec.id,T+1).counts.ready,2);
 const second=dispatchTaskPlan(dir,spec.id,DISPATCH,8,T+2);
 assert.equal(second.dispatched,2);
 assert.equal(meshStatus(dir).counts.pending,10);
 assert.throws(()=>dispatchTaskPlan(dir,spec.id,DISPATCH,9,T+3),/1–8/);
});
test("plan digest, node payload, job bindings fail closed on persisted tampering",t=>{
 const dir=fixture(t);
 stageTaskPlan(dir,plan(),STAGE,T);
 const first=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,2,T+1);
 const file=join(dir,"mesh-state.json");
 const original=readFileSync(file,"utf8");
 for(const corrupt of [
  s=>{s.phase17Plans[0].compiled.nodes[0].input.samples=[88,99]},
  s=>{s.phase17Plans[0].launched.profile="phase17:invalid"},
  s=>{s.phase17PlansRequired=true;delete s.phase17Plans},
 ]) {
  const value=JSON.parse(original);corrupt(value);
  writeFileSync(file,JSON.stringify(value));
  assert.throws(()=>inspectTaskPlan(dir,"phase17-demo",T+2),/Phase 17|compiled plan|integrity/);
  writeFileSync(file,original);
 }
 assert.equal(inspectTaskPlan(dir,"phase17-demo",T+2).nodes[0].jobId,
    first.jobs[0].jobId);
});
test("fresh Node process recovers plan and is prevented from redispatching a committed node",t=>{
 const dir=fixture(t);
 stageTaskPlan(dir,plan(),STAGE,T);
 const first=dispatchTaskPlan(dir,"phase17-demo",DISPATCH,8,T+1);
 const child=spawnSync(process.execPath,["--input-type=module","-e",[
  'import {inspectTaskPlan,dispatchTaskPlan} from "./mesh-state.mjs";',
  'const d=process.env.PHASE17_DATA;',
  'const view=inspectTaskPlan(d,"phase17-demo",1700000000002);',
  'const tick=dispatchTaskPlan(d,"phase17-demo","DISPATCH_APPROVED_MESH_PLAN",8,1700000000002);',
  'console.log(JSON.stringify({view,tick}));',
 ].join("\n")],{cwd:new URL(".",import.meta.url),
    env:{...process.env,PHASE17_DATA:dir},timeout:12000});
 assert.equal(child.status,0,child.stderr.toString());
 const response=JSON.parse(child.stdout.toString());
 assert.equal(response.tick.dispatched,0);
 assert.equal(response.view.nodes.find(n=>n.id==="profile").jobId,first.jobs[0].jobId);
 assert.equal(listJobs(dir).length,1);
});
test("CLI exposes read-only dry run, stage, inspect and explicit dispatch",t=>{
 const dir=fixture(t);
 const json=join(dir,"plan.json");
 writeFileSync(json,JSON.stringify(plan()));
 const cli=(args)=>spawnSync(process.execPath,["host/cli.mjs","mesh","plan",...args],
  {cwd:new URL("..",import.meta.url),env:{...process.env,ELDRITCH_NATIVE_DATA:dir},timeout:12000});
 const preview=cli(["dry-run",json]);
 assert.equal(preview.status,0,preview.stderr.toString());
 assert.equal(JSON.parse(preview.stdout.toString()).staged,false);
 const staged=cli(["stage",json,STAGE]);
 assert.equal(staged.status,0,staged.stderr.toString());
 const dispatch=cli(["dispatch","phase17-demo",DISPATCH,"2"]);
 assert.equal(dispatch.status,0,dispatch.stderr.toString());
 assert.equal(JSON.parse(dispatch.stdout.toString()).dispatched,1);
 const inspected=cli(["inspect","phase17-demo"]);
 assert.equal(inspected.status,0,inspected.stderr.toString());
 assert.equal(JSON.parse(inspected.stdout.toString()).nodes.length,3);
});
