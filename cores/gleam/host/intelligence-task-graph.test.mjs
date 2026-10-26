import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordExperiment} from './intelligence-development-memory.mjs';
import {validateTaskGraph,scheduleTaskGraph,auditTaskGraph} from './intelligence-task-graph.mjs';
import {registerTaskBatch,runTaskBatch,inspectTaskBatch,planTaskBatch,
  reconcileTaskBatch,auditTaskBatch} from './intelligence-task-orchestrator.mjs';
const fixture=fn=>{const dir=mkdtempSync(join(tmpdir(),'eldritch-phase34-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}};
const tasks=()=>[
  {goal:'performance-metrics',values:[4,8],dependsOn:[]},
  {goal:'performance-metrics',values:[10,20],dependsOn:[0]},
  {goal:'performance-metrics',values:[2,3],dependsOn:[0]},
  {goal:'performance-metrics',values:[7,11],dependsOn:[1,2]},
  {goal:'performance-metrics',values:[100],dependsOn:[]}
];
const batch=()=>({key:'phase34-dependency-batch',tasks:tasks()});
const mock=(calls,fail=-1)=>(dir,values)=>{
  const index=calls.length;
  calls.push([...values]);
  if(index===fail)throw Error('synthetic failure');
  return {schema:1,goal:'performance-metrics',
    result:values.reduce((a,b)=>a+b,0),
    decisionSeq:101+index*2,verificationSeq:102+index*2};
};
test('Phase 34 validates acyclic bounded graph and rejects future, duplicate, self edges',()=>{
  const graph=validateTaskGraph(tasks());
  assert.equal(graph.nodes,5);
  assert.equal(graph.edges,4);
  assert.deepEqual(graph.dependencies[3],[1,2]);
  for(const dependsOn of [[0],[2],[-1],[0,0],[1.5]]){
    const x=tasks();x[1].dependsOn=dependsOn;
    assert.throws(()=>validateTaskGraph(x),/dependency edge/);
  }
  assert.throws(()=>validateTaskGraph([]),/bounded/);
});
test('Phase 34 schedules only proven prerequisites and resumes DAG in topological order',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  const calls=[],executor=mock(calls);
  const first=runTaskBatch(dir,batch().key,{maxItems:2,executor});
  assert.equal(first.counts.verified,2);
  assert.equal(first.counts.pending,3);
  const second=runTaskBatch(dir,batch().key,{maxItems:3,executor});
  assert.equal(second.complete,true);
  assert.equal(second.counts.verified,5);
  assert.deepEqual(calls,[[4,8],[10,20],[2,3],[7,11],[100]]);
  assert.equal(runTaskBatch(dir,batch().key,{executor}).executedThisRun,0);
  assert.equal(auditTaskBatch(dir,batch().key,{verifyReceipts:false}).healthy,true);
}));
test('Phase 34 blocks descendants after failed dependency, but runs independent branches',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  const calls=[];
  const result=runTaskBatch(dir,batch().key,{executor:mock(calls,0)});
  assert.equal(result.counts.failed,1);
  assert.equal(result.counts.blocked,3);
  assert.equal(result.counts.verified,1);
  assert.equal(result.complete,true);
  assert.deepEqual(calls,[[4,8],[100]]);
  assert.deepEqual(result.tasks.filter(x=>x.status==='blocked').map(x=>x.index),
    [1,2,3]);
  assert.equal(runTaskBatch(dir,batch().key,{executor:mock(calls)}).executedThisRun,0);
}));
test('Phase 34 quarantined prerequisite blocks descendants without replay',()=>fixture(dir=>{
  const reg=registerTaskBatch(dir,batch());
  recordExperiment(dir,{type:'batch-item-started',batchKey:batch().key,
    index:0,registrationSeq:reg.registrationSeq,
    inputSha256:reg.tasks[0].inputSha256});
  assert.throws(()=>runTaskBatch(dir,batch().key,{executor:mock([])}),/quarantined/);
  reconcileTaskBatch(dir,batch().key,{dryRun:false});
  const calls=[];
  const result=runTaskBatch(dir,batch().key,{executor:mock(calls)});
  assert.equal(result.counts.quarantined,1);
  assert.equal(result.counts.blocked,3);
  assert.equal(result.counts.verified,1);
  assert.deepEqual(calls,[[100]]);
}));
test('Phase 34 planner classifies blocked, waiting and ready deterministically',()=>{
  const graph=validateTaskGraph(tasks());
  const states=tasks().map(()=>({status:'pending'}));
  assert.deepEqual(scheduleTaskGraph(graph,states).ready,[0,4]);
  states[0].status='verified';
  assert.deepEqual(scheduleTaskGraph(graph,states).ready,[1,2,4]);
  states[1].status='failed';
  const result=scheduleTaskGraph(graph,states);
  assert.deepEqual(result.blocked,[3]);
  assert.deepEqual(result.ready,[2,4]);
});

test('Phase 34 independent DAG auditor rejects forged chronological authorization',()=>{
  const states=tasks().map((task,index)=>({
    index,dependsOn:task.dependsOn,status:'verified',
    reservationSeq:10+index*2,terminalSeq:11+index*2
  }));
  assert.equal(auditTaskGraph({tasks:states}).healthy,true);
  states[1].reservationSeq=9;
  const bad=auditTaskGraph({tasks:states});
  assert.equal(bad.healthy,false);
  assert(bad.issues.some(x=>x.code==='UNVERIFIED_PREREQUISITE'));
});

test('Phase 34 explainable batch plan is read-only and tracks readiness',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  const before=inspectTaskBatch(dir,batch().key);
  const plan=planTaskBatch(dir,batch().key);
  assert.deepEqual(plan.ready,[0,4]);
  assert.deepEqual(plan.waiting,[1,2,3]);
  assert.equal(plan.graph.edges,4);
  assert.equal(plan.readOnly,true);
  assert.deepEqual(inspectTaskBatch(dir,batch().key),before);
}));
