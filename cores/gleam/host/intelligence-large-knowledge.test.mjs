import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeAtomicJSON } from './store.mjs';
import { learnedStrategies, knowledgeStats } from './intelligence-acquisition.mjs';
import { inspectDevelopment } from './intelligence-development.mjs';
test('reasoning stays correct as the persistent generated-capability catalog exceeds 2,048 facts',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-knowledge-scale-'));
  try {
    const facts=[
      {subject:'set',predicate:'provides',object:'stable-unique'},
      {subject:'set',predicate:'complexity',object:'linear'},
    ];
    for(let i=0;i<3000;i++)
      facts.push({subject:'cap-'+i,predicate:'implements',
        object:'numeric-transform',category:'eldritch'});
    writeAtomicJSON(join(dir,'development-knowledge.json'),
      {schema:1,facts,rejected:[],sources:[]});
    assert.equal(knowledgeStats(dir).facts,3002);
    const reasoning=learnedStrategies(dir);
    assert(reasoning.proofs.some(p=>p.ruleId==='select-set'));
    const inspection=inspectDevelopment(dir);
    assert(inspection.objectives.some(x=>x.id==='learned-unique'));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
