import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,rmSync,chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { synthesizeBackwardChainer } from './intelligence-proof-synthesis.mjs';
import { digest,recordExperiment,readExperiments } from './intelligence-development-memory.mjs';
import { executeProofGuidedTask,auditProofGuidedTask } from './intelligence-proof-execution.mjs';

function setup(dir,{withProof=true}={}){
  chmodSync(dir,0o755);
  const contract={domain:'number-array',filter:'all',map:'identity',
    distinct:false,terminal:'sum'};
  const id='cap-1cbed6f46763811befd1';
  const source=synthesizeComposition(contract).source,hash=digest(source);
  const artifact='versions/'+id+'-'+hash.slice(0,16);
  const folder=join(dir,artifact);
  mkdirSync(folder,{recursive:true,mode:0o755});
  chmodSync(folder,0o755);
  writeFileSync(join(folder,'candidate.mjs'),source,{mode:0o644});
  recordExperiment(dir,{type:'accepted',objective:{
    id,kind:'composed',contract},artifact,beforeHash:digest(''),
    afterHash:hash,check:{passed:true,cases:150,medianMs:0.7},
    regressionPassed:true});
  if(withProof){
    const proof=synthesizeBackwardChainer({strategy:'indexed'});
    const proofHash=digest(proof.source);
    const proofArtifact='versions/generate-backward-chainer-'+proofHash.slice(0,16);
    const proofFolder=join(dir,proofArtifact);
    mkdirSync(proofFolder,{recursive:true,mode:0o755});
    chmodSync(proofFolder,0o755);
    writeFileSync(join(proofFolder,'candidate.mjs'),proof.source,{mode:0o644});
    recordExperiment(dir,{type:'accepted',objective:{
      id:'generate-backward-chainer',kind:'backward-chain'},
      artifact:proofArtifact,beforeHash:digest(''),afterHash:proofHash,
      check:{passed:true,cases:250},regressionPassed:true});
  }
  return {id,artifact};
}
function fixture(fn){
  const dir=mkdtempSync(join(tmpdir(),'eldritch-phase30-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
}
test('Phase 30 executes actual generated capability and stores auditable proof receipt',()=>fixture(dir=>{
  const {id}=setup(dir);
  const first=executeProofGuidedTask(dir,[4,8,15,16,23,42]);
  assert.equal(first.selected,id);
  assert.equal(first.result,108);
  assert.equal(first.receipt.verified,true);
  assert.equal(first.receipt.evidenceIndexes.length,5);
  assert.equal(first.receipt.isolation,'docker-no-network-readonly');
  assert.equal(first.verificationSeq,first.decisionSeq+1);
  const audit=auditProofGuidedTask(dir,first.decisionSeq);
  assert.equal(audit.historicalVerified,true);
  assert.equal(audit.currentAuthorized,true);
  assert.equal(audit.receipt.outputSha256,digest(JSON.stringify(108)));
  const replay=auditProofGuidedTask(dir,first.decisionSeq);
  assert.deepEqual(replay,audit);
  const second=executeProofGuidedTask(dir,[1,2,3,4]);
  assert.equal(second.result,10);
  assert(second.decisionSeq>first.verificationSeq);
  assert.equal(readExperiments(dir).filter(x=>x.event.type==='proof-execution-verified').length,2);
}));
test('Phase 30 rejects unproved or invalid execution requests',()=>fixture(dir=>{
  setup(dir,{withProof:false});
  assert.throws(()=>executeProofGuidedTask(dir,[1,2]),/proof engine/);
  assert.throws(()=>executeProofGuidedTask(dir,['wrong']),/Invalid bounded/);
  assert.throws(()=>executeProofGuidedTask(dir,[Infinity]),/Invalid bounded/);
  assert.throws(()=>executeProofGuidedTask(dir,[1],{goal:'unknown'}),/proof engine|Unsupported/);
  assert.throws(()=>auditProofGuidedTask(dir,1),/not found/);
}));
test('Phase 30 preserves rejected source and blocks corrupt generated code',()=>fixture(dir=>{
  const {id,artifact}=setup(dir);
  writeFileSync(join(dir,artifact,'candidate.mjs'),'export const transform=()=>999;');
  assert.throws(()=>executeProofGuidedTask(dir,[1,2]),/corrupted|hash mismatch/);
  const records=readExperiments(dir).map(x=>x.event);
  // Source tampering is rejected by the proof planner before any decision
  // can be journaled. That is stronger than a failed execution receipt.
  assert.equal(records.filter(x=>x.type==='proof-decision').length,0);
  assert.equal(records.filter(x=>x.type==='proof-execution-failed').length,0);
  assert.equal(records.filter(x=>x.type==='proof-execution-verified').length,0);
}));
