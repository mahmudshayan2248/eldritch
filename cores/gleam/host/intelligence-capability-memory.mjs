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
  if(!valid(id)||contract?.domain!=='number-array'||
    !['all','positive','negative','even','odd','nonzero'].includes(contract.filter)||
    !['identity','absolute','square','double','increment','negate'].includes(contract.map)||
    !['sum','count','min','max','sorted','average'].includes(contract.terminal)||
    typeof contract.distinct!=='boolean')
    throw Error('Invalid verified capability provenance');
  const properties=[
    ['implements','number-array-transform'],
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
    if(graph.facts.length>=2048)throw Error('Verified knowledge capacity exhausted');
    graph.facts.push(fact);existing.add(key);added++;
  }
  if(added)writeAtomicJSON(join(dir,'development-knowledge.json'),graph);
  return {added,total:graph.facts.length};
}
