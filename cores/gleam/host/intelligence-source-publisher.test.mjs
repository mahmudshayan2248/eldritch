import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { recordExperiment, digest } from './intelligence-development-memory.mjs';
const script=fileURLToPath(new URL('../scripts/export-evolution-sources.mjs',import.meta.url));
test('accepted executable source is published as browsable code and a genuine diff',()=>{
  const root=mkdtempSync(join(tmpdir(),'eldritch-export-test-'));
  try{
    const store=join(root,'store'),out=join(root,'public');
    mkdirSync(store);
    const source='export function transform(values) { return values.filter(Boolean); }\n';
    const hash=digest(source),id='cap-12345678';
    const artifact='versions/'+id+'-'+hash.slice(0,16);
    const location=join(store,artifact);
    mkdirSync(location,{recursive:true});
    writeFileSync(join(location,'candidate.mjs'),source);
    writeFileSync(join(location,'source.diff'),'--- a/original.mjs\n+++ b/candidate.mjs\n+source\n');
    recordExperiment(store,{type:'accepted',objective:{id,kind:'composed',
      problem:'Useful filtered input',contract:{domain:'number-array'}},
      artifact,afterHash:hash,check:{passed:true,cases:14},
      regressionPassed:true});
    let result=spawnSync(process.execPath,[script,store,out],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.equal(readFileSync(join(out,id+'.mjs'),'utf8'),source);
    assert.equal(JSON.parse(readFileSync(join(out,'manifest.json'),'utf8')).accepted,1);
    assert.match(readFileSync(join(out,'README.md'),'utf8'),/ELDRITCH/);
    assert(existsSync(join(out,id+'.diff')));
    writeFileSync(join(location,'candidate.mjs'),'tampered');
    result=spawnSync(process.execPath,[script,store,out],{encoding:'utf8'});
    assert.notEqual(result.status,0,'Corrupted code cannot be published');
  }finally{rmSync(root,{recursive:true,force:true});}
});
