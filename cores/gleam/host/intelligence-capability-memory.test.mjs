import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilityFacts, syncVerifiedCapabilityKnowledge } from './intelligence-capability-memory.mjs';
import { knowledgeStats, knowledgeGraph } from './intelligence-acquisition.mjs';
import { digest } from './intelligence-development-memory.mjs';
test('independently accepted programs become provenance-linked reusable knowledge',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-capability-memory-'));
  try {
    const event={type:'accepted',objective:{
      id:'cap-1234567890abcdef1234',kind:'composed',
      contract:{domain:'number-array',filter:'positive',map:'square',distinct:true,terminal:'sum'},
    },afterHash:digest('export function transform() {}'),
    check:{passed:true},regressionPassed:true};
    assert.equal(capabilityFacts(event).length,5);
    assert.equal(syncVerifiedCapabilityKnowledge(dir,[{event}]).added,5);
    assert.equal(syncVerifiedCapabilityKnowledge(dir,[{event}]).added,0);
    assert.equal(knowledgeStats(dir).facts,5);
    assert(knowledgeGraph(dir).facts.every(f=>f.sourceHash===event.afterHash));
    const rejected={...event,type:'rejected'};
    assert.equal(capabilityFacts(rejected).length,0);
    assert.equal(syncVerifiedCapabilityKnowledge(dir,[{event:rejected}]).added,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('unverified generated programs cannot become capability facts',()=>{
  const event={type:'accepted',objective:{
    id:'cap-1234567890abcdef1234',kind:'composed',
    contract:{domain:'number-array',filter:'positive',map:'square',distinct:true,terminal:'sum'},
  },afterHash:digest('source'),check:{passed:false},regressionPassed:true};
  assert.deepEqual(capabilityFacts(event),[]);
  assert.throws(()=>capabilityFacts({...event,check:{passed:true},
    objective:{...event.objective,contract:{...event.objective.contract,map:'execute'}}}),/provenance/);
});
