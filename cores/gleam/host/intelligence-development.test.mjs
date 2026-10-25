import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { synthesize, parseModule } from './intelligence-synthesis.mjs';
import { readExperiments, recordExperiment, digest } from './intelligence-development-memory.mjs';
import { ingestReference, learnedStrategies, knowledgeStats } from './intelligence-acquisition.mjs';
import { inspectDevelopment, recoverDevelopment, rollbackDevelopment } from './intelligence-development.mjs';
import { isolatedCheck } from './intelligence-experiment-isolation.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));
const temporary=fn=>{const dir=mkdtempSync(join(tmpdir(),'eldritch-development-test-'));try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}};
test('append-only development memory detects edits and preserves interrupted tails',()=>temporary(dir=>{
  recordExperiment(dir,{type:'objective',id:'first'}); recordExperiment(dir,{type:'rejected',reason:'test'});
  assert.equal(readExperiments(dir).length,2);
  appendFileSync(join(dir,'experiments.jsonl'),'{"interrupted":');
  assert.throws(()=>readExperiments(dir),/Interrupted/);
  assert.equal(readExperiments(dir,{recoverTail:true}).length,2);
  const text=readFileSync(join(dir,'experiments.jsonl'),'utf8');
  writeFileSync(join(dir,'experiments.jsonl'),text.replace('first','other'));
  assert.throws(()=>readExperiments(dir),/integrity/);
}));
test('new knowledge enables an unavailable strategy and persists across process reload',()=>temporary(dir=>{
  assert.equal(learnedStrategies(dir).proofs.length,0);
  assert.equal(inspectDevelopment(dir).objectives.some(x=>x.id==='learned-unique'),false);
  ingestReference(dir,join(host,'evolution-fixtures'),'reference.json');
  const stats=knowledgeStats(dir);
  assert.equal(stats.facts,2); assert.equal(stats.rejected,2);
  assert.equal(learnedStrategies(dir).proofs[0].ruleId,'select-set');
  assert.equal(inspectDevelopment(dir).objectives.some(x=>x.id==='learned-unique'),true);
  ingestReference(dir,join(host,'evolution-fixtures'),'reference.json');
  assert.equal(knowledgeStats(dir).facts,2);
  const child=spawnSync(process.execPath,[join(host,'intelligence-development-cli.mjs'),'knowledge',dir],{encoding:'utf8'});
  assert.equal(child.status,0); assert.deepEqual(JSON.parse(child.stdout).stats,stats);
  assert.throws(()=>ingestReference(dir,join(host,'evolution-fixtures'),'../intelligence-planner.mjs'),/approved/);
}));
test('AST transformations preserve syntax and enforce scope preconditions',()=>{
  const original=readFileSync(join(host,'intelligence-planner.mjs'),'utf8');
  for(const kind of ['ranking','refactor']) {
    const result=synthesize({kind},original,'test'); assert.notEqual(result.source,original); parseModule(result.source);
  }
  assert.throws(()=>synthesize({kind:'refactor'},'const activeNodes = 1;','rename'),/collision/);
  assert.throws(()=>synthesize({kind:'unsupported'},'','x'));
});
test('inspection uses evidence and planner selects missing utility without supplied edit',()=>temporary(dir=>{
  const inspection=inspectDevelopment(dir);
  assert.equal(inspection.selected.id,'generate-unique');
  assert(inspection.modules.length>100); assert.equal(inspection.plan.order.at(-1).id,'remember');
  assert.deepEqual(recoverDevelopment(dir),{});
}));
test('isolated code cannot read host secret, write source or use network',()=>temporary(dir=>{
  chmodSync(dir,0o755);
  writeFileSync(join(dir,'candidate.mjs'),'export const value=1;', {mode:0o644});
  writeFileSync(join(dir,'oracle.mjs'),`import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
assert.throws(()=>readFileSync('/workspace/eldritch/AGENTS.md'));
assert.throws(()=>writeFileSync('/experiment/candidate.mjs','changed'));
try { await fetch('https://example.com',{signal:AbortSignal.timeout(300)}); throw Error('network escaped'); } catch(e) { assert.notEqual(e.message,'network escaped'); }
console.log(JSON.stringify({passed:true,cases:3}));`,{mode:0o644});
  writeFileSync(join(dir,'intelligence-core.test.mjs'),'import assert from \"node:assert/strict\"; assert.equal(1,1);'); chmodSync(join(dir,'intelligence-core.test.mjs'),0o644);
  chmodSync(join(dir,'candidate.mjs'),0o644); chmodSync(join(dir,'oracle.mjs'),0o644);
  const result=isolatedCheck(dir,'unique');
  assert.equal(result.passed,true,JSON.stringify(result)); assert.equal(result.isolation,'docker-no-network-readonly');
}));

test('accepted snapshots recover without checkpoint and rollback preserves artifacts',()=>temporary(dir=>{
  mkdirSync(join(dir,'versions'));
  writeFileSync(join(dir,'versions/candidate.mjs'),'export const answer = 42;');
  recordExperiment(dir,{type:'accepted',objective:{id:'test'},artifact:'versions',afterHash:digest('export const answer = 42;'),beforeHash:digest('')});
  assert.equal(recoverDevelopment(dir).test.hash,digest('export const answer = 42;'));
  assert.deepEqual(rollbackDevelopment(dir,'test'),{});
  assert.equal(readFileSync(join(dir,'versions/candidate.mjs'),'utf8'),'export const answer = 42;');
  writeFileSync(join(dir,'versions/candidate.mjs'),'corruption');
  assert.throws(()=>recoverDevelopment(dir),/corrupted/);
}));
