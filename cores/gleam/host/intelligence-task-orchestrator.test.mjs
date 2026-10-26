import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordExperiment,readExperiments} from './intelligence-development-memory.mjs';
import {registerTaskBatch,inspectTaskBatch,reconcileTaskBatch,
  runTaskBatch,auditTaskBatch} from './intelligence-task-orchestrator.mjs';

const fixture=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-phase33-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const batch=(key='batch-verified-0001')=>({key,tasks:[
  {goal:'performance-metrics',values:[4,8,15,16,23,42]},
  {goal:'performance-metrics',values:[1,2,3]},
  {goal:'performance-metrics',values:[100,-20,7]}
]});
const fake=(calls,failIndex=-1)=>()=>{
  const index=calls.length;
  calls.push(index);
  if(index===failIndex)throw Error('Simulated Docker failure');
  const input=[108,6,87][index];
  return {schema:1,goal:'performance-metrics',result:input,
    decisionSeq:100+index*2,verificationSeq:101+index*2};
};
test('Phase 33 registers immutable idempotent batches and rejects key reuse',()=>fixture(dir=>{
  const initial=registerTaskBatch(dir,batch());
  assert.equal(initial.reused,false);
  assert.equal(initial.counts.pending,3);
  const again=registerTaskBatch(dir,batch());
  assert.equal(again.reused,true);
  assert.equal(again.registrationSeq,initial.registrationSeq);
  assert.equal(readExperiments(dir).length,1);
  assert.throws(()=>registerTaskBatch(dir,{
    key:batch().key,tasks:[{goal:'performance-metrics',values:[999]}]
  }),/Idempotency key reused/);
  assert.throws(()=>registerTaskBatch(dir,{key:'bad',tasks:[]}),/Invalid bounded/);
}));
test('Phase 33 executes only pending work and safely resumes partial batches',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  const calls=[];
  const executor=fake(calls);
  const first=runTaskBatch(dir,batch().key,{maxItems:1,executor});
  assert.equal(first.executedThisRun,1);
  assert.equal(first.counts.verified,1);
  assert.equal(first.counts.pending,2);
  const second=runTaskBatch(dir,batch().key,{maxItems:2,executor});
  assert.equal(second.executedThisRun,2);
  assert.equal(second.complete,true);
  assert.deepEqual(second.tasks.map(x=>x.result),[108,6,87]);
  assert.deepEqual(calls,[0,1,2]);
  const again=runTaskBatch(dir,batch().key,{executor});
  assert.equal(again.executedThisRun,0);
  assert.deepEqual(calls,[0,1,2]);
  const audit=auditTaskBatch(dir,batch().key,{verifyReceipts:false});
  assert.equal(audit.verifiedReceipts,3);
  assert.equal(audit.healthy,true);
}));
test('Phase 33 records failures without silently replaying failed work',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  const calls=[];
  const report=runTaskBatch(dir,batch().key,{executor:fake(calls,1)});
  assert.equal(report.counts.verified,2);
  assert.equal(report.counts.failed,1);
  assert.equal(report.complete,true);
  runTaskBatch(dir,batch().key,{executor:fake(calls)});
  assert.equal(calls.length,3);
}));
test('Phase 33 quarantines ambiguous reservations after crash without executing them',()=>fixture(dir=>{
  const original=registerTaskBatch(dir,batch());
  recordExperiment(dir,{type:'batch-item-started',
    batchKey:batch().key,index:0,registrationSeq:original.registrationSeq,
    inputSha256:original.tasks[0].inputSha256});
  const before=readExperiments(dir).length;
  const preview=reconcileTaskBatch(dir,batch().key);
  assert.deepEqual(preview.uncertain,[0]);
  assert.equal(preview.reexecuted,false);
  assert.equal(readExperiments(dir).length,before);
  assert.throws(()=>runTaskBatch(dir,batch().key,{executor:()=>{throw Error('never');}}),
    /quarantined/);
  const recovered=reconcileTaskBatch(dir,batch().key,{dryRun:false});
  assert.equal(recovered.state.counts.quarantined,1);
  const calls=[];
  const done=runTaskBatch(dir,batch().key,{executor:(d,v)=>{
    calls.push(v);
    return {schema:1,goal:'performance-metrics',
      result:v.reduce((a,b)=>a+b,0),
      decisionSeq:100+calls.length*2,verificationSeq:101+calls.length*2};
  }});
  assert.equal(done.counts.quarantined,1);
  assert.equal(done.counts.verified,2);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],[1,2,3]);
  assert.equal(reconcileTaskBatch(dir,batch().key,{dryRun:false}).uncertain.length,0);
}));
test('Phase 33 rejects orphan, duplicate, and forged batch completions',()=>fixture(dir=>{
  registerTaskBatch(dir,batch());
  recordExperiment(dir,{type:'batch-item-verified',batchKey:batch().key,
    index:0,reservationSeq:99,result:3});
  assert.throws(()=>inspectTaskBatch(dir,batch().key),/Orphan/);
}));
test('Phase 33 caps batch size and individual task input size',()=>fixture(dir=>{
  assert.throws(()=>registerTaskBatch(dir,{
    key:'batch-overlarge',tasks:Array.from({length:33},()=>({
      goal:'performance-metrics',values:[1]}))
  }),/Invalid bounded/);
  assert.throws(()=>registerTaskBatch(dir,{
    key:'batch-overlarge',tasks:[{
      goal:'performance-metrics',values:Array(4097).fill(1)}]
  }),/Invalid bounded/);
  assert.throws(()=>registerTaskBatch(dir,{
    key:'batch-nonfinite',tasks:[{goal:'performance-metrics',values:[Infinity]}]
  }),/Invalid bounded/);
}));
