import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverCapabilityObjectives, prioritizeCapabilityObjectives, interpretCapability } from './intelligence-capability-discovery.mjs';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { parseModule, synthesize } from './intelligence-synthesis.mjs';
import { inspectDevelopment } from './intelligence-development.mjs';
import { recordExperiment } from './intelligence-development-memory.mjs';

const host=fileURLToPath(new URL('.',import.meta.url));
test('grammar discovers over 100 behaviorally distinct, deterministic objectives',()=>{
  const first=discoverCapabilityObjectives({limit:160});
  assert.equal(first.length,160);
  assert.deepEqual(first,discoverCapabilityObjectives({limit:160}));
  assert.equal(new Set(first.map(x=>x.id)).size,first.length);
  assert.equal(new Set(first.map(x=>x.discovery.signature)).size,first.length);
  const accepted=new Set(first.slice(0,12).map(x=>x.id));
  const next=discoverCapabilityObjectives({accepted,limit:160});
  assert.equal(next.length,160);
  assert(next.every(x=>!accepted.has(x.id)));
  assert.equal(interpretCapability({filter:'positive',map:'double',distinct:true,terminal:'sum'},[-1,1,1,2]),6);
});

test('AST synthesizer creates executable modules for distinct typed contracts',()=>{
  const objectives=discoverCapabilityObjectives({limit:30});
  for(const objective of objectives) {
    const candidate=synthesize(objective,'','compose-ast');
    assert.match(candidate.source,/export function transform/);
    assert.equal(parseModule(candidate.source).body.length,1);
    assert.equal(candidate.transformation.representation,'ESTree');
    assert.deepEqual(candidate,synthesizeComposition(objective.contract));
  }
  assert.throws(()=>synthesizeComposition({domain:'number-array',filter:'arbitrary_js',map:'identity',terminal:'sum',distinct:false}));
});

test('held-out verifier runs real generated code and rejects incorrect source',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-composition-test-'));
  try {
    const oracleSource=join(dir,'oracle.mjs');
    copyFileSync(join(host,'evolution-fixtures/capability-oracle.mjs'),oracleSource);
    const specs=discoverCapabilityObjectives({limit:25}).filter((x,i)=>i%5===0);
    for(const item of specs){
      const candidate=synthesizeComposition(item.contract);
      writeFileSync(join(dir,'candidate.mjs'),candidate.source);
      writeFileSync(join(dir,'contract.json'),JSON.stringify(item.contract));
      const good=spawnSync(process.execPath,[oracleSource,'composed',join(dir,'candidate.mjs')],{
        cwd:dir,encoding:'utf8',timeout:10000});
      assert.equal(good.status,0,good.stderr);
      const result=JSON.parse(good.stdout.trim().split('\n').at(-1));
      assert.equal(result.passed,true);
      assert(result.cases>=100);
    }
    const broken=specs[0];
    writeFileSync(join(dir,'candidate.mjs'),'export function transform(values) { return 999; }');
    writeFileSync(join(dir,'contract.json'),JSON.stringify(broken.contract));
    const bad=spawnSync(process.execPath,[oracleSource,'composed',join(dir,'candidate.mjs')],{encoding:'utf8',timeout:10000});
    assert.notEqual(bad.status,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('inspector generates new objectives after the original fixed registry is exhausted',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-discovery-test-'));
  try {
    for(const id of ['generate-unique','optimize-inference','optimize-ranking',
      'refactor-planner','generate-reachability','learned-unique',
      'generate-development-scheduler','generate-knowledge-index',
      'generate-backward-chainer'])
      recordExperiment(dir,{type:'exhausted',id});
    const inspected=inspectDevelopment(dir);
    assert.equal(inspected.selected.kind,'composed');
    assert(inspected.objectives.length>=100);
    assert(inspected.selected.id.startsWith('cap-'));
    recordExperiment(dir,{type:'exhausted',id:inspected.selected.id});
    const second=inspectDevelopment(dir);
    assert.notEqual(second.selected.id,inspected.selected.id);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('planning prioritizes novel operators learned from previous experiments',()=>{
  const objectives=discoverCapabilityObjectives({limit:30});
  const completed=[objectives[0].contract];
  const scored=prioritizeCapabilityObjectives(objectives,completed);
  assert.equal(scored.length,objectives.length);
  assert(scored[0].benefit < scored.find(x=>x.contract.filter==='all' && x.contract.map==='absolute').benefit);
  assert(scored[0].benefit<5);
  assert.equal(scored[0].discovery.priorCapabilities,1);
});
