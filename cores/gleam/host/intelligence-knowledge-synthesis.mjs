// Compositional AST synthesis of a reusable indexed knowledge-graph query engine.
// The resulting module is an independently tested experimental artifact.
import { parse } from 'acorn';
import { generate } from 'astring';

export function synthesizeKnowledgeIndex({strategy='indexed'}={}) {
  if(!['indexed','scanning'].includes(strategy))throw Error('Unknown knowledge-index synthesis strategy');
  const setup=`
export function buildKnowledgeIndex(facts) {
  if(!Array.isArray(facts)||facts.length>16384)throw Error('Invalid knowledge graph size');
  const dimensions=['subject','predicate','object','category','source'];
  const ids=new Map(dimensions.map(key=>[key,new Map()]));
  const outgoing=new Map(), verified=[];
  for(let i=0;i<facts.length;i++) {
    const fact=facts[i];
    if(!fact || ['subject','predicate','object'].some(key=>
      typeof fact[key]!=='string'||fact[key].length>512))
      throw Error('Invalid graph fact at '+i);
    if(fact.confidence!==undefined && (!Number.isFinite(fact.confidence)||
       fact.confidence<0||fact.confidence>1))
      throw Error('Invalid fact confidence');
    const copy={...fact};
    verified.push(copy);
    for(const key of dimensions) {
      const value=copy[key];
      if(typeof value!=='string')continue;
      const map=ids.get(key);
      if(!map.has(value))map.set(value,[]);
      map.get(value).push(i);
    }
    if(!outgoing.has(copy.subject))outgoing.set(copy.subject,[]);
    outgoing.get(copy.subject).push(i);
  }
  function validateQuery(query) {
    if(!query||typeof query!=='object'||Array.isArray(query))
      throw Error('Invalid knowledge query');
    const limit=query.limit??25,offset=query.offset??0;
    const minConfidence=query.minConfidence??0;
    if(!Number.isSafeInteger(limit)||limit<1||limit>256||
       !Number.isSafeInteger(offset)||offset<0||offset>16384||
       !Number.isFinite(minConfidence)||minConfidence<0||minConfidence>1)
      throw Error('Invalid query pagination or confidence');
    for(const key of dimensions)
      if(query[key]!==undefined&&(typeof query[key]!=='string'||query[key].length>512))
        throw Error('Invalid query filter');
    return {limit,offset,minConfidence};
  }
  `;
  const selector=strategy==='indexed'
    ?`
    const choices=dimensions.filter(key=>query[key]!==undefined)
      .map(key=>ids.get(key).get(query[key])??[]);
    const candidates=choices.length?choices.reduce((shortest,next)=>
       next.length<shortest.length?next:shortest):verified.map((_,i)=>i);
    `
    :`const candidates=verified.map((_,i)=>i);`;
  const tail=`
  function query(query={}) {
    const {limit,offset,minConfidence}=validateQuery(query);
    ${selector}
    let total=0;
    const matches=[];
    for(const i of candidates) {
      const fact=verified[i];
      if(dimensions.some(key=>query[key]!==undefined && fact[key]!==query[key]))
        continue;
      if((fact.confidence??1)<minConfidence)continue;
      if(total>=offset && matches.length<limit)matches.push({index:i,...fact});
      total++;
    }
    return {schema:1,total,offset,limit,results:matches};
  }
  function path(start,goal,{predicate,maxHops=5,minConfidence=0}={}) {
    if(typeof start!=='string'||typeof goal!=='string'||
      start.length>512||goal.length>512||
      (predicate!==undefined&&(typeof predicate!=='string'||predicate.length>512))||
      !Number.isSafeInteger(maxHops)||maxHops<0||maxHops>8||
      !Number.isFinite(minConfidence)||minConfidence<0||minConfidence>1)
      throw Error('Invalid proof path request');
    if(start===goal)return {found:true,hops:0,evidence:[]};
    const queue=[{node:start,evidence:[]}],seen=new Set([start]);
    for(let cursor=0;cursor<queue.length;cursor++) {
      const current=queue[cursor];
      if(current.evidence.length>=maxHops)continue;
      for(const i of outgoing.get(current.node)??[]) {
        const fact=verified[i];
        if(predicate!==undefined && fact.predicate!==predicate)continue;
        if((fact.confidence??1)<minConfidence)continue;
        if(seen.has(fact.object))continue;
        const evidence=[...current.evidence,{index:i,...fact}];
        if(fact.object===goal)return {found:true,hops:evidence.length,evidence};
        seen.add(fact.object);
        queue.push({node:fact.object,evidence});
      }
    }
    return {found:false,hops:null,evidence:[]};
  }
  function statistics() {
    const categories={},predicates={},sources={};
    for(const fact of verified) {
      const category=fact.category??'uncategorized';
      const source=fact.source??'unspecified';
      categories[category]=(categories[category]??0)+1;
      predicates[fact.predicate]=(predicates[fact.predicate]??0)+1;
      sources[source]=(sources[source]??0)+1;
    }
    return {schema:1,total:verified.length,
      distinctSubjects:ids.get('subject').size,
      distinctPredicates:ids.get('predicate').size,
      categories,predicates,sources};
  }
  return {query,path,statistics};
}
export function queryKnowledge(facts,request={}) {
  const index=buildKnowledgeIndex(facts);
  return {
    schema:1,
    query:index.query(request.query??{}),
    proof:request.path?index.path(request.path.from,request.path.to,request.path):null,
    statistics:index.statistics(),
  };
}
`;
  const tree=parse(setup+tail,{ecmaVersion:2022,sourceType:'module'});
  const source='// ELDRITCH-generated indexed knowledge query engine.\n'+generate(tree);
  return {source,transformation:{kind:'knowledge-index',strategy,
    representation:'ESTree',subsystems:['exact-index','query-pagination',
      'confidence-filtering','path-evidence','graph-statistics'],
    bytes:Buffer.byteLength(source)}};
}
