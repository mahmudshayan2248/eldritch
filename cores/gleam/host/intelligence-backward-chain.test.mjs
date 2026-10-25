import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync,
  rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { synthesize, parseModule } from './intelligence-synthesis.mjs';
import { synthesizeBackwardChainer } from './intelligence-proof-synthesis.mjs';
import { recordExperiment, digest, readExperiments } from './intelligence-development-memory.mjs';
import { writeAtomicJSON } from './store.mjs';
import { inspectDevelopment, recoverDevelopment } from './intelligence-development.mjs';
import { proveVerifiedGoal, auditDevelopmentReasoning,
  developmentProofRules } from './intelligence-proof-runtime.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));
const temp=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-phase28-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const a=(subject,predicate,object)=>({subject,predicate,object});

test('Phase 28 program synthesis creates substantive executable and bounded backward-chaining code',()=>{
  const outputs=new Set();
  for(const strategy of ['indexed','scanning']){
    const out=synthesize({kind:'backward-chain'},'',strategy);
    assert.deepEqual(out,synthesizeBackwardChainer({strategy}));
    assert(out.source.length>2500);
    assert.equal(out.transformation.representation,'ESTree');
    parseModule(out.source);
    assert.match(out.source,/function proveGoal/);
    assert.match(out.source,/unify/);
    assert.match(out.source,/maxSteps/);
    outputs.add(out.source);
  }
  assert.equal(outputs.size,2);
  assert.throws(()=>synthesizeBackwardChainer({strategy:'arbitrary-code'}));
  assert.throws(()=>synthesize({kind:'backward-chain'},'existing source','indexed'));
});

test('Independent reference closure verifies successful, missing, cyclic and bounded goals',()=>temp(dir=>{
  copyFileSync(join(host,'evolution-fixtures/backward-chain-oracle.mjs'),
    join(dir,'oracle.mjs'));
  for(const strategy of ['indexed','scanning']){
    writeFileSync(join(dir,'candidate.mjs'),synthesizeBackwardChainer({strategy}).source);
    const run=spawnSync(process.execPath,[join(dir,'oracle.mjs'),
      'backward-chain',join(dir,'candidate.mjs')],{
      cwd:dir,encoding:'utf8',timeout:25000});
    assert.equal(run.status,0,run.stderr.slice(-5000));
    const report=JSON.parse(run.stdout.trim().split('\n').at(-1));
    assert.equal(report.passed,true);
    assert(report.cases>1500);
  }
  writeFileSync(join(dir,'candidate.mjs'),
    "export const proveGoal=()=>({schema:1,engine:'eldritch-generated-backward-chainer',status:'proved',proved:true,proof:null});");
  const bad=spawnSync(process.execPath,[join(dir,'oracle.mjs'),
    'backward-chain',join(dir,'candidate.mjs')],{encoding:'utf8',timeout:20000});
  assert.notEqual(bad.status,0,'Incorrect generated proof must fail the independent verifier');
}));

test('Development inspector discovers actual goal-directed reasoning objective',()=>temp(dir=>{
  const inspector=inspectDevelopment(dir);
  const objective=inspector.objectives.find(x=>x.id==='generate-backward-chainer');
  assert.equal(objective.kind,'backward-chain');
  assert.deepEqual(objective.strategies,['indexed','scanning']);
  assert.equal(inspector.selected.id,'generate-unique');
}));

test('Accepted generated program proves a real software capability from durable sourced facts',()=>temp(dir=>{
  chmodSync(dir,0o755);
  const program=synthesizeBackwardChainer({strategy:'indexed'});
  const sha=digest(program.source);
  const artifact='versions/generate-backward-chainer-'+sha.slice(0,16);
  const directory=join(dir,artifact);
  mkdirSync(directory,{recursive:true,mode:0o755});
  chmodSync(directory,0o755);
  writeFileSync(join(directory,'candidate.mjs'),program.source,{mode:0o644});
  const facts=[
    a('cap-real','implements','number-array-transform'),
    a('cap-real','filters','all'),
    a('cap-real','maps','identity'),
    a('cap-real','aggregates','sum'),
    a('cap-real','distinct','disabled'),
    a('cap-other','maps','square'),
  ].map((fact,i)=>({...fact,category:'eldritch',
    source:'verified-experiment',sourceHash:'f'.repeat(64),
    confidence:i===5?0.5:1}));
  writeAtomicJSON(join(dir,'development-knowledge.json'),
    {schema:1,facts,rejected:[],sources:[]});
  recordExperiment(dir,{type:'accepted',objective:{
    id:'generate-backward-chainer',kind:'backward-chain',
    problem:'Reason from actual evidence to practical development decision'},
    artifact,afterHash:sha,beforeHash:digest(''),check:{passed:true,cases:2946},
    regressionPassed:true});
  assert.equal(recoverDevelopment(dir)['generate-backward-chainer'].hash,sha);
  const actual=proveVerifiedGoal(dir,{goal:a('cap-real','can-process',
    'performance-metrics'),options:{minConfidence:1,maxDepth:6}});
  assert.equal(actual.status,'proved');
  assert.equal(actual.proved,true);
  assert.equal(actual.proof.ruleId,'telemetry-sum-processor');
  assert.equal(actual.proof.premises[0].ruleId,'telemetry-sum-ready');
  assert.deepEqual(actual.sourceFactIndexes,[0,1,2,3,4]);
  assert.equal(actual.verifiedAgainstPersistentFacts,true);
  const audit=auditDevelopmentReasoning(dir);
  assert.equal(audit.proved,true);
  assert.equal(audit.ruleLayers,2);
  assert.deepEqual(audit.sourceFactIndexes,[0,1,2,3,4]);
  const absent=proveVerifiedGoal(dir,{goal:a('cap-other','can-process',
    'performance-metrics')});
  assert.equal(absent.proved,false);
  assert.equal(absent.status,'unproved');
  assert.deepEqual(absent.sourceFactIndexes,[]);
  const restricted=proveVerifiedGoal(dir,{goal:a('cap-real','can-process',
    'performance-metrics'),options:{maxDepth:1}});
  assert.equal(restricted.status,'budget-exhausted');
  const request=join(dir,'request.json');
  writeFileSync(request,JSON.stringify({goal:a('cap-real','can-process',
    'performance-metrics')}));
  const cli=spawnSync(process.execPath,[join(host,'intelligence-development-cli.mjs'),
    'prove-goal',dir,request],{encoding:'utf8',timeout:25000});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).proved,true);
  assert.equal(readExperiments(dir).length,1);
  writeFileSync(join(directory,'candidate.mjs'),
    'export function proveGoal() { return {proved:true}; }');
  assert.throws(()=>proveVerifiedGoal(dir,{goal:a('cap-real','can-process',
    'performance-metrics')}),/corrupted|mismatch/);
}));
