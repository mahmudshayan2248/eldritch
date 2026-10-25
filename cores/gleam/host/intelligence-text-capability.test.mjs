import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { discoverTextCapabilityObjectives, interpretTextCapability } from './intelligence-text-capability.mjs';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { parseModule } from './intelligence-synthesis.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));

test('textual grammar enumerates behaviorally distinct program objectives',()=>{
  const specs=discoverTextCapabilityObjectives({limit:100});
  assert(specs.length>=75);
  assert.equal(new Set(specs.map(x=>x.id)).size,specs.length);
  assert.equal(new Set(specs.map(x=>x.discovery.signature)).size,specs.length);
  assert.deepEqual(specs,discoverTextCapabilityObjectives({limit:100}));
  const example={domain:'string-array',filter:'nonempty',map:'lowercase',distinct:true,terminal:'sorted'};
  assert.deepEqual(interpretTextCapability(example,['B','a','B','','A']),['a','b']);
  const reverse={domain:'string-array',filter:'all',map:'reverse',distinct:false,terminal:'first'};
  assert.equal(interpretTextCapability(reverse,['🙂a']),'a🙂');
});

test('text programs are executable and independently pass held-out behavioral oracle',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-text-synthesis-test-'));
  try {
    const oracle=join(dir,'oracle.mjs');
    copyFileSync(join(host,'evolution-fixtures/text-capability-oracle.mjs'),oracle);
    const specs=discoverTextCapabilityObjectives({limit:36})
      .filter((x,i)=>i%6===0);
    for(const spec of specs) {
      const candidate=synthesizeComposition(spec.contract);
      assert.equal(parseModule(candidate.source).body.length,1);
      writeFileSync(join(dir,'candidate.mjs'),candidate.source);
      writeFileSync(join(dir,'contract.json'),JSON.stringify(spec.contract));
      const result=spawnSync(process.execPath,[oracle,'composed',join(dir,'candidate.mjs')],{
        cwd:dir,encoding:'utf8',timeout:10000});
      assert.equal(result.status,0,result.stderr);
      assert.equal(JSON.parse(result.stdout.trim().split('\n').at(-1)).passed,true);
    }
    writeFileSync(join(dir,'candidate.mjs'),'export function transform(values) { return null; }');
    writeFileSync(join(dir,'contract.json'),JSON.stringify(specs[0].contract));
    const fail=spawnSync(process.execPath,[oracle,'composed',join(dir,'candidate.mjs')],{
      cwd:dir,encoding:'utf8',timeout:10000});
    assert.notEqual(fail.status,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
