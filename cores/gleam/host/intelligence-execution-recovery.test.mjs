import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordExperiment,readExperiments} from './intelligence-development-memory.mjs';
import {auditExecutionLedger} from './intelligence-execution-ledger.mjs';
import {reconcileInterruptedProofExecutions} from './intelligence-execution-recovery.mjs';
const fixture=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-phase32-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const decision=()=>({type:'proof-decision',selected:'cap-test',goal:'performance-metrics'});
test('Phase 32 dry run detects interrupted decisions without journal mutations',()=>fixture(dir=>{
  const row=recordExperiment(dir,decision());
  const before=readExperiments(dir);
  const dry=reconcileInterruptedProofExecutions(dir);
  assert.deepEqual(dry.decisionSequences,[row.seq]);
  assert.equal(dry.recovered,0);
  assert.equal(dry.reexecuted,false);
  assert.deepEqual(readExperiments(dir),before);
}));
test('Phase 32 reconciliation records fail-closed outcomes and never executes code',()=>fixture(dir=>{
  const first=recordExperiment(dir,decision());
  const second=recordExperiment(dir,decision());
  const recovered=reconcileInterruptedProofExecutions(dir,{dryRun:false});
  assert.equal(recovered.recovered,2);
  assert.equal(recovered.reexecuted,false);
  assert.equal(recovered.ledgerHealthy,true);
  const audit=auditExecutionLedger(dir);
  assert.equal(audit.healthy,true);
  assert.equal(audit.failed,2);
  assert.equal(audit.incomplete,0);
  assert.equal(reconcileInterruptedProofExecutions(dir,{dryRun:false}).recovered,0);
  const terminals=readExperiments(dir).filter(row=>
    row.event.type==='proof-execution-failed');
  assert.deepEqual(terminals.map(row=>row.event.decisionSeq),[first.seq,second.seq]);
  assert(terminals.every(row=>row.event.recovery?.reexecuted===false));
}));
test('Phase 32 refuses to hide orphan or duplicate terminal records',()=>fixture(dir=>{
  recordExperiment(dir,{type:'proof-execution-failed',
    decisionSeq:123,reason:'forged'});
  recordExperiment(dir,decision());
  assert.throws(()=>reconcileInterruptedProofExecutions(dir,{dryRun:false}),
    /Refusing recovery/);
  assert.equal(readExperiments(dir).length,2);
}));
test('Phase 32 rejects invalid recovery policies and excessive reconciliation',()=>fixture(dir=>{
  recordExperiment(dir,decision());
  assert.throws(()=>reconcileInterruptedProofExecutions(dir,{maxRecoveries:0}),
    /policy/);
  assert.throws(()=>reconcileInterruptedProofExecutions(dir,{maxRecoveries:0,dryRun:false}),
    /policy/);
  recordExperiment(dir,decision());
  assert.throws(()=>reconcileInterruptedProofExecutions(dir,{maxRecoveries:1}),
    /budget/);
}));
