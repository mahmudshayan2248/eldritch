// Evidence-backed learned capability facts from independently validated source.
// This records what an experimental artifact demonstrated, not arbitrary claims.
import { join } from 'node:path';
import { knowledgeGraph } from './intelligence-acquisition.mjs';
import { writeAtomicJSON } from './store.mjs';

const valid=x=>typeof x==='string' && /^[a-z][a-z0-9:_-]{0,79}$/.test(x);
export function capabilityFacts(event) {
  if(event?.type!=='accepted'||event.objective?.kind!=='composed'||
    event.check?.passed!==true||event.regressionPassed!==true||
    !/^[a-f0-9]{64}$/.test(event.afterHash||''))
    return [];
  const {id,contract}=event.objective;
  const numeric=contract?.domain==='number-array';
  const textual=contract?.domain==='string-array';
  const filters=numeric?['all','positive','negative','even','odd','nonzero']:
    ['all','nonempty','contains-a','prefix-a','length-three','suffix-s'];
  const maps=numeric?['identity','absolute','square','double','increment','negate']:
    ['identity','lowercase','uppercase','trim','reverse'];
  const terminals=numeric?['sum','count','min','max','sorted','average']:
    ['count','sorted','joined','first','last'];
  if(!valid(id)||(!numeric&&!textual)||!filters.includes(contract.filter)||
    !maps.includes(contract.map)||!terminals.includes(contract.terminal)||
    typeof contract.distinct!=='boolean')
    throw Error('Invalid verified capability provenance');
  const properties=[
    ['implements',contract.domain==='number-array'?'number-array-transform':'string-array-transform'],
    ['filters',contract.filter],
    ['maps',contract.map],
    ['aggregates',contract.terminal],
    ['distinct',contract.distinct?'enabled':'disabled'],
  ];
  return properties.map(([predicate,object])=>({
    subject:id,predicate,object,category:'eldritch',confidence:1,
    source:'verified-experiment',sourceHash:event.afterHash,
    experimental:true,
  }));
}

export function syncVerifiedCapabilityKnowledge(dir,records) {
  if(!Array.isArray(records))throw Error('Expected verified experiment journal');
  const graph=knowledgeGraph(dir);
  const existing=new Set(graph.facts.map(f=>JSON.stringify([f.subject,f.predicate,f.object])));
  let added=0;
  for(const row of records)for(const fact of capabilityFacts(row.event)){
    const key=JSON.stringify([fact.subject,fact.predicate,fact.object]);
    if(existing.has(key))continue;
    if(graph.facts.length>=16384)throw Error('Verified knowledge capacity exhausted');
    graph.facts.push(fact);existing.add(key);added++;
  }
  if(added)writeAtomicJSON(join(dir,'development-knowledge.json'),graph);
  return {added,total:graph.facts.length};
}
