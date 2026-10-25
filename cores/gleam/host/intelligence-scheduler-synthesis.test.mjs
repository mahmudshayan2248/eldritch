import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileDevelopmentScheduler } from './intelligence-scheduler-synthesis.mjs';
import { synthesize, parseModule } from './intelligence-synthesis.mjs';
import { inspectDevelopment } from './intelligence-development.mjs';
import { chooseVerifiedDevelopmentObjective } from './intelligence-scheduler-runtime.mjs';
import { digest } from './intelligence-development-memory.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));
const temporary=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-scheduler-test-'));
  try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
test('ELDRITCH compiles a substantive, modular scheduler from three planning policies',()=>{
  const sources=new Set();
  for(const policy of ['balanced','coverage','throughput']){
    const result=synthesize({kind:'scheduler'},'',policy);
    assert.equal(result.transformation.representation,'ESTree');
    assert(result.source.length>3500,'Generated scheduler is not a trivial utility');
    const ast=parseModule(result.source);
    assert(ast.body.some(x=>x.type==='ExportNamedDeclaration' &&
      x.declaration?.id?.name==='scheduleObjectives'));
    sources.add(result.source);
    assert.deepEqual(result,compileDevelopmentScheduler({policy}));
  }
  assert.equal(sources.size,3);
  assert.throws(()=>synthesize({kind:'scheduler'},'old source','balanced'));
  assert.throws(()=>compileDevelopmentScheduler({policy:'arbitrary-code'}));
});
test('generated scheduler passes independent randomized contract evaluation',()=>temporary(dir=>{
  const oracle=join(dir,'oracle.mjs');
  copyFileSync(join(host,'evolution-fixtures/scheduler-oracle.mjs'),oracle);
  for(const policy of ['balanced','coverage','throughput']){
    writeFileSync(join(dir,'candidate.mjs'),compileDevelopmentScheduler({policy}).source);
    writeFileSync(join(dir,'contract.json'),JSON.stringify({policy}));
    const result=spawnSync(process.execPath,[oracle,'scheduler',join(dir,'candidate.mjs')],{
      encoding:'utf8',timeout:20000});
    assert.equal(result.status,0,result.stderr);
    const details=JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.equal(details.passed,true);
    assert(details.cases>=160,'Insufficient held-out cases');
  }
  writeFileSync(join(dir,'candidate.mjs'),
    'export function scheduleObjectives() { return { selected:null }; }');
  writeFileSync(join(dir,'contract.json'),JSON.stringify({policy:'balanced'}));
  const bad=spawnSync(process.execPath,[oracle,'scheduler',join(dir,'candidate.mjs')],{
    encoding:'utf8',timeout:20000});
  assert.notEqual(bad.status,0,'Incorrect scheduler must fail independent oracle');
}));
test('the development inspector detects the missing scheduler as a real objective',()=>temporary(dir=>{
  const inspection=inspectDevelopment(dir);
  const objective=inspection.objectives.find(x=>x.id==='generate-development-scheduler');
  assert.equal(objective.kind,'scheduler');
  assert.deepEqual(objective.strategies,['balanced','coverage','throughput']);
}));
test('accepted generated scheduler selects actual objectives using Docker; corrupt code never runs',()=>temporary(dir=>{
  chmodSync(dir,0o755);
  const content=compileDevelopmentScheduler({policy:'coverage'}).source;
  const hash=digest(content),relative='versions/generate-development-scheduler-'+hash.slice(0,16)+'/candidate.mjs';
  const directory=join(dir,'versions','generate-development-scheduler-'+hash.slice(0,16));
  mkdirSync(directory,{recursive:true,mode:0o755});
  writeFileSync(join(directory,'candidate.mjs'),content,{mode:0o644});
  chmodSync(directory,0o755);chmodSync(join(directory,'candidate.mjs'),0o644);
  const heads={'generate-development-scheduler':{path:relative,hash}};
  const inspection=inspectDevelopment(dir);
  const selected=chooseVerifiedDevelopmentObjective(dir,heads,inspection,[]);
  assert.equal(selected.engine,'docker-verified-generated-scheduler');
  assert(inspection.objectives.some(x=>x.id===selected.selected?.id));
  assert(selected.evidence.queue.length>=1);
  writeFileSync(join(directory,'candidate.mjs'),'export function scheduleObjectives() {}');
  assert.throws(()=>chooseVerifiedDevelopmentObjective(dir,heads,inspection,[]),
    /digest mismatch/);
}));
