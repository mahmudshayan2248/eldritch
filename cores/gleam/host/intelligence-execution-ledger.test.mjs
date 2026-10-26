import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordExperiment,digest } from './intelligence-development-memory.mjs';
import { auditExecutionLedger } from './intelligence-execution-ledger.mjs';
const fixture=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-ledger-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const h=x=>digest(x);
const plan=()=>{
  const body={schema:1,goal:'performance-metrics',
    policy:'proof-first-confidence-steps-id',selected:'cap-one',
    selectedProof:{id:'cap-one',proved:true,
      sourceSha256:h('module'),proofSourceSha256:h('prover'),
      evidenceIndexes:[1,2,3,4,5]},proofRequired:true};
  return {...body,manifestSha256:digest(JSON.stringify(body))};
};
const decision=()=>({type:'proof-decision',schema:1,
  goal:'performance-metrics',selected:'cap-one',plan:plan(),
  inputSha256:h('input'),sourceSha256:h('module')});
const receipt=d=>({schema:1,goal:d.goal,selected:d.selected,
  sourceSha256:d.sourceSha256,proofSha256:d.plan.selectedProof.proofSourceSha256,
  manifestSha256:d.plan.manifestSha256,inputSha256:d.inputSha256,
  outputSha256:h('output'),evidenceIndexes:[1,2,3,4,5],
  isolation:'docker-no-network-readonly',verified:true});
test('Phase 31 read-only auditor identifies valid history without changing journal',()=>fixture(dir=>{
  const d=decision(),before=recordExperiment(dir,d);
  recordExperiment(dir,{type:'proof-execution-verified',
    decisionSeq:before.seq,receipt:receipt(d)});
  const first=auditExecutionLedger(dir);
  assert.equal(first.healthy,true);
  assert.equal(first.historical,1);
  assert.equal(first.invalid,0);
  assert.equal(first.decisions,1);
  assert.deepEqual(first,auditExecutionLedger(dir));
}));
test('Phase 31 rejects missing, orphan, duplicate and forged outcomes',()=>fixture(dir=>{
  recordExperiment(dir,{type:'proof-execution-verified',
    decisionSeq:900,receipt:{}});
  const d=decision(),row=recordExperiment(dir,d);
  const forged=receipt(d);
  forged.outputSha256='not-a-hash';
  recordExperiment(dir,{type:'proof-execution-verified',
    decisionSeq:row.seq,receipt:forged});
  recordExperiment(dir,{type:'proof-execution-verified',
    decisionSeq:row.seq,receipt:receipt(d)});
  const unfinished=recordExperiment(dir,decision());
  const audit=auditExecutionLedger(dir);
  assert.equal(audit.healthy,false);
  assert.equal(audit.invalid,4);
  assert.deepEqual(audit.issues.map(x=>x.code),[
    'ORPHAN_TERMINAL','DUPLICATE_TERMINAL',
    'INVALID_RECEIPT','INCOMPLETE_DECISION'
  ]);
  assert.equal(audit.incomplete,1);
  assert.equal(unfinished.seq,5);
}));
test('Phase 31 distinguishes recorded failures from invalid receipts',()=>fixture(dir=>{
  const row=recordExperiment(dir,decision());
  recordExperiment(dir,{type:'proof-execution-failed',
    decisionSeq:row.seq,reason:'hash mismatch'});
  const audit=auditExecutionLedger(dir);
  assert.equal(audit.healthy,true);
  assert.equal(audit.failed,1);
  assert.equal(audit.invalid,0);
  assert.throws(()=>auditExecutionLedger(dir,{maxDecisions:0}),/budget/);
}));
