import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { synthesizeBackwardChainer } from './intelligence-proof-synthesis.mjs';
import { planVerifiedCapability } from './intelligence-proof-planner.mjs';
import { digest, recordExperiment } from './intelligence-development-memory.mjs';
import { listVerifiedCapabilities, executeVerifiedCapability,
  analyzeDevelopmentWithGeneratedCode } from './intelligence-capability-runtime.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));

test('ELDRITCH actually executes its accepted generated function on user input and its own real journal',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-real-capability-'));
  try{
    chmodSync(dir,0o755);
    const contract={domain:'number-array',filter:'all',
      map:'identity',distinct:false,terminal:'sum'};
    const objective={id:'cap-1cbed6f46763811befd1',kind:'composed',
      problem:'Aggregate numeric development telemetry',contract};
    const source=synthesizeComposition(contract).source;
    const hash=digest(source),artifact='versions/'+objective.id+'-'+hash.slice(0,16);
    const location=join(dir,artifact);
    mkdirSync(location,{recursive:true,mode:0o755});
    chmodSync(location,0o755);
    writeFileSync(join(location,'candidate.mjs'),source,{mode:0o644});
    const event={type:'accepted',objective,artifact,
      beforeHash:digest(''),afterHash:hash,
      check:{passed:true,cases:142,medianMs:1.25},regressionPassed:true};
    recordExperiment(dir,event);
    assert.equal(listVerifiedCapabilities(dir,'number-array')[0].id,objective.id);
    const output=executeVerifiedCapability(dir,objective.id,[4,8,15,16,23,42]);
    assert.equal(output.result,108);
    assert.equal(output.executed,true);
    assert.equal(output.isolation,'docker-no-network-readonly');
    const telemetry=analyzeDevelopmentWithGeneratedCode(dir);
    assert.equal(telemetry.samples,1);
    assert.equal(telemetry.totalMedianMs,1.25);
    assert.equal(telemetry.verifiedAgainstIndependentSum,true);
    assert.equal(telemetry.reasoningGate,null);
    // Accept ELDRITCH's verified generated proof engine and verify that it
    // authorizes the REAL numeric telemetry operation using the capability
    // facts reconstructed from the persistent accepted experiment record.
    const prover=synthesizeBackwardChainer({strategy:'indexed'});
    const proverHash=digest(prover.source);
    const proverArtifact='versions/generate-backward-chainer-'+proverHash.slice(0,16);
    const proverLocation=join(dir,proverArtifact);
    mkdirSync(proverLocation,{recursive:true,mode:0o755});
    chmodSync(proverLocation,0o755);
    writeFileSync(join(proverLocation,'candidate.mjs'),prover.source,{mode:0o644});
    recordExperiment(dir,{type:'accepted',objective:{
      id:'generate-backward-chainer',kind:'backward-chain'},
      artifact:proverArtifact,afterHash:proverHash,beforeHash:digest(''),
      check:{passed:true,cases:250},regressionPassed:true});
    const planned=planVerifiedCapability(dir);
    assert.equal(planned.selected,objective.id);
    assert.equal(planned.selectedProof.proved,true);
    assert.equal(planned.selectedProof.evidenceIndexes.length,5);
    assert.equal(planned.proofRequired,true);
    assert.equal(planned.manifestSha256,planVerifiedCapability(dir).manifestSha256);
    assert.throws(()=>planVerifiedCapability(dir,{goal:'unsupported'}),/Unsupported/);
    assert.throws(()=>planVerifiedCapability(dir,{maxCandidates:1000}),/unbounded/);
    const proofGatedTelemetry=analyzeDevelopmentWithGeneratedCode(dir);
    assert.equal(proofGatedTelemetry.reasoningGate.proved,true);
    assert.equal(proofGatedTelemetry.proofPlan.selected,objective.id);
    assert.equal(proofGatedTelemetry.proofPlan.policy,'proof-first-confidence-steps-id');
    assert.equal(proofGatedTelemetry.reasoningGate.engine,
      'docker-verified-generated-backward-chainer');
    assert.equal(proofGatedTelemetry.reasoningGate.sourceFactIndexes.length,5);
    assert.equal(proofGatedTelemetry.totalMedianMs,telemetry.totalMedianMs);
    const input=join(dir,'real-values.json');
    writeFileSync(input,JSON.stringify([1,2,3,4]));
    const cli=spawnSync(process.execPath,[join(host,'intelligence-development-cli.mjs'),
      'apply',dir,objective.id,input],{encoding:'utf8',timeout:25000});
    assert.equal(cli.status,0,cli.stderr);
    assert.equal(JSON.parse(cli.stdout).result,10);
    assert.throws(()=>executeVerifiedCapability(dir,objective.id,['wrong-domain']),
      /domain/);
    writeFileSync(join(location,'candidate.mjs'),'export function transform() { return 999; }');
    assert.throws(()=>executeVerifiedCapability(dir,objective.id,[1,2]),/corrupted|hash mismatch/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
