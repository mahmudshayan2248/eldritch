import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordExperiment,readExperiments} from './intelligence-development-memory.mjs';
import {validateTaskBindings,resolveTaskInputs,auditTaskInputBinding} from './intelligence-task-dataflow.mjs';
import {registerTaskBatch,runTaskBatch,inspectTaskBatch,auditTaskBatch,
  reconcileTaskBatch,planTaskBatch} from './intelligence-task-orchestrator.mjs';
const fixture=fn=>{const dir=mkdtempSync(join(tmpdir(),'eldritch-phase35-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}};
const batch=()=>({key:'phase35-dataflow-batch-v1',tasks:[
  {goal:'performance-metrics',values:[4,8],dependsOn:[]},
  {goal:'performance-metrics',values:[5],dependsOn:[0],inputFrom:[0]},
  {goal:'performance-metrics',values:[3],dependsOn:[0],inputFrom:[0]},
  {goal:'performance-metrics',values:[7],dependsOn:[1,2],inputFrom:[1,2]},
  {goal:'performance-metrics',values:[100],dependsOn:[]}
]});
const mock=(log,fail=-1)=>(dir,values)=>{
  const index=log.length;log.push([...values]);
  if(index===fail)throw Error('simulated failure');
  return {schema:1,goal:'performance-metrics',result:values.reduce((a,b)=>a+b,0),
    decisionSeq:index*2+100,verificationSeq:index*2+101};
};
test('Phase 35 executes genuine multi-hop parent-output numeric dataflow',()=>fixture(dir=>{
  const request=batch();
  assert.deepEqual(validateTaskBindings(request.tasks),[[],[0],[0],[1,2],[]]);
  registerTaskBatch(dir,request);
  const log=[],executor=mock(log);
  const first=runTaskBatch(dir,request.key,{maxItems:2,executor});
  assert.equal(first.counts.verified,2);
  const resumed=runTaskBatch(dir,request.key,{maxItems:5,executor});
  assert.equal(resumed.counts.verified,5);
  assert.deepEqual(resumed.tasks.map(x=>x.result),[12,17,15,39,100]);
  assert.deepEqual(log,[[4,8],[5,12],[3,12],[7,17,15],[100]]);
  const audit=auditTaskBatch(dir,request.key,{verifyReceipts:false});
  assert.equal(audit.healthy,true);
  assert.equal(audit.verifiedReceipts,5);
  assert.equal(runTaskBatch(dir,request.key,{executor}).executedThisRun,0);
  const registration=readExperiments(dir).find(x=>x.event.type==='batch-registered');
  const started=readExperiments(dir).find(x=>x.event.type==='batch-item-started'&&x.event.index===3);
  const reconstructed=resolveTaskInputs(registration.event.tasks[3],3,resumed.tasks);
  assert.deepEqual(reconstructed.values,[7,17,15]);
  assert.equal(auditTaskInputBinding(registration.event.tasks[3],3,resumed.tasks,started.event).bindings,2);
}));
test('Phase 35 rejects undeclared, cyclic, duplicate or oversized input bindings',()=>{
  const malformed=[
    {dependsOn:[0],inputFrom:[1]},
    {dependsOn:[0],inputFrom:[0,0]},
    {dependsOn:[],inputFrom:[0]},
    {dependsOn:[0],inputFrom:[-1]},
    {dependsOn:[0],inputFrom:['0']}
  ];
  for(const change of malformed){
    const b=batch();Object.assign(b.tasks[1],change);
    assert.throws(()=>validateTaskBindings(b.tasks),/Invalid inputFrom/);
  }
  const oversized=batch();oversized.tasks[1].values=Array(4096).fill(1);
  assert.throws(()=>validateTaskBindings(oversized.tasks),/capacity/);
});
test('Phase 35 parent failures prevent dataflow descendants from executing',()=>fixture(dir=>{
  const b=batch();registerTaskBatch(dir,b);
  const calls=[],result=runTaskBatch(dir,b.key,{executor:mock(calls,0)});
  assert.equal(result.counts.failed,1);
  assert.equal(result.counts.blocked,3);
  assert.equal(result.counts.verified,1);
  assert.deepEqual(calls,[[4,8],[100]]);
}));
test('Phase 35 crashes quarantine ambiguous parent and block every dataflow descendant',()=>fixture(dir=>{
  const b=batch(),registered=registerTaskBatch(dir,b);
  recordExperiment(dir,{type:'batch-item-started',batchKey:b.key,index:0,
    registrationSeq:registered.registrationSeq,
    inputSha256:registered.tasks[0].inputSha256});
  assert.deepEqual(reconcileTaskBatch(dir,b.key).uncertain,[0]);
  reconcileTaskBatch(dir,b.key,{dryRun:false});
  const log=[],result=runTaskBatch(dir,b.key,{executor:mock(log)});
  assert.equal(result.counts.quarantined,1);
  assert.equal(result.counts.blocked,3);
  assert.deepEqual(log,[[100]]);
}));
test('Phase 35 rejects forged provenance hashes in its append-only journal',()=>fixture(dir=>{
  const b=batch(),reg=registerTaskBatch(dir,b);
  recordExperiment(dir,{type:'batch-item-started',batchKey:b.key,index:0,
    registrationSeq:reg.registrationSeq,inputSha256:reg.tasks[0].inputSha256});
  recordExperiment(dir,{type:'batch-item-verified',batchKey:b.key,index:0,
    reservationSeq:reg.registrationSeq+1,decisionSeq:101,
    verificationSeq:102,result:12,
    outputSha256:reg.requestSha256});
  assert.throws(()=>inspectTaskBatch(dir,b.key),/Invalid batch verification/);
}));
