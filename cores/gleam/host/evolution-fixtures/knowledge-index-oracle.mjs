// Independent, trusted knowledge-graph evaluator. Never generated from the candidate.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const [kind,file]=process.argv.slice(2);
if(kind!=='knowledge-index')throw Error('Wrong knowledge verification kind');
const candidate=await import(pathToFileURL(file));
if(typeof candidate.buildKnowledgeIndex!=='function'||
   typeof candidate.queryKnowledge!=='function')
  throw Error('Missing indexed knowledge API');
const dimensions=['subject','predicate','object','category','source'];
function referenceQuery(facts,opts={}) {
  const limit=opts.limit??25,offset=opts.offset??0,minConfidence=opts.minConfidence??0;
  const matching=facts.map((f,i)=>({index:i,...f})).filter(f=>
    dimensions.every(key=>opts[key]===undefined || opts[key]===f[key])&&
    (f.confidence??1)>=minConfidence);
  return {schema:1,total:matching.length,offset,limit,
    results:matching.slice(offset,offset+limit)};
}
function referenceShortestLength(facts,start,goal,opts={}) {
  if(start===goal)return 0;
  const maxHops=opts.maxHops??5;
  const minConfidence=opts.minConfidence??0;
  let frontier=new Set([start]),seen=new Set([start]);
  for(let hop=1;hop<=maxHops;hop++) {
    const next=new Set();
    for(const node of frontier)for(const fact of facts) {
      if(fact.subject!==node ||
        (opts.predicate!==undefined && fact.predicate!==opts.predicate) ||
        (fact.confidence??1)<minConfidence)continue;
      if(fact.object===goal)return hop;
      if(!seen.has(fact.object))next.add(fact.object);
    }
    for(const node of next)seen.add(node);
    frontier=next;
    if(!frontier.size)break;
  }
  return null;
}
function validateEvidence(facts,result,start,goal,opts){
  assert.equal(result.found,result.hops!==null);
  const expected=referenceShortestLength(facts,start,goal,opts);
  assert.equal(result.hops,expected,'Proof length must be the shortest admissible path');
  if(expected===null){assert.deepEqual(result.evidence,[]);return;}
  assert.equal(result.evidence.length,expected);
  let node=start;
  for(const edge of result.evidence){
    assert.deepEqual(edge,{index:edge.index,...facts[edge.index]},
      'Proof must cite an actual input fact at a real index');
    assert.equal(edge.subject,node);
    if(opts.predicate!==undefined)assert.equal(edge.predicate,opts.predicate);
    assert((edge.confidence??1)>=(opts.minConfidence??0));
    node=edge.object;
  }
  assert.equal(node,goal);
}
function referenceStats(facts){
  const categories={},predicates={},sources={};
  for(const fact of facts){
    const increment=(target,key)=>target[key]=(target[key]??0)+1;
    increment(categories,fact.category??'uncategorized');
    increment(predicates,fact.predicate);
    increment(sources,fact.source??'unspecified');
  }
  return {schema:1,total:facts.length,
    distinctSubjects:new Set(facts.map(f=>f.subject)).size,
    distinctPredicates:new Set(facts.map(f=>f.predicate)).size,
    categories,predicates,sources};
}
let cases=0;
const check=(actual,expected)=>{assert.deepEqual(actual,expected);cases++};
const facts=[
  {subject:'cap-a',predicate:'implements',object:'number-array-transform',
    category:'eldritch',source:'verified-experiment',confidence:1},
  {subject:'cap-b',predicate:'implements',object:'string-array-transform',
    category:'eldritch',source:'verified-experiment',confidence:1},
  {subject:'cap-a',predicate:'depends-on',object:'cap-b',
    category:'eldritch',source:'verified-experiment',confidence:0.9},
  {subject:'cap-b',predicate:'depends-on',object:'cap-c',
    category:'eldritch',source:'verified-experiment',confidence:0.8},
  {subject:'cap-a',predicate:'depends-on',object:'cap-c',
    category:'eldritch',source:'unverified',confidence:0.2},
];
const instance=candidate.buildKnowledgeIndex(facts);
check(instance.query({predicate:'implements'}),referenceQuery(facts,{predicate:'implements'}));
check(instance.query({subject:'cap-a',minConfidence:0.7}),
  referenceQuery(facts,{subject:'cap-a',minConfidence:0.7}));
check(instance.statistics(),referenceStats(facts));
check(candidate.queryKnowledge(facts,{query:{predicate:'depends-on'},
  path:{from:'cap-a',to:'cap-c',predicate:'depends-on',minConfidence:0.7}}).query,
  referenceQuery(facts,{predicate:'depends-on'}));
validateEvidence(facts,instance.path('cap-a','cap-c',
  {predicate:'depends-on',minConfidence:0.7}), 'cap-a','cap-c',
  {predicate:'depends-on',minConfidence:0.7});cases++;
check(instance.path('cap-a','cap-a',{maxHops:0}),
  {found:true,hops:0,evidence:[]});
for(const bad of [{limit:0},{limit:257},{offset:-1},{minConfidence:2},
  {predicate:17}]){assert.throws(()=>instance.query(bad));cases++;}
for(const bad of [{maxHops:9},{minConfidence:-0.1},{predicate:3}]){
  assert.throws(()=>instance.path('cap-a','cap-b',bad));cases++;
}
assert.throws(()=>candidate.buildKnowledgeIndex([{subject:3,predicate:'p',object:'o'}]));
cases++;
let seed=0x1e1d275;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;}
for(let dataset=0;dataset<42;dataset++){
  const sample=[];
  const count=16+(rand()%180);
  for(let i=0;i<count;i++){
    const n=rand(),m=rand(),p=rand();
    sample.push({subject:'node-'+(n%19),predicate:['edge','owns','knows'][m%3],
      object:'node-'+(p%19),category:['eldritch','algorithms'][p%2],
      source:'source-'+(n%4),confidence:((p%11)/10)});
  }
  const index=candidate.buildKnowledgeIndex(sample);
  check(index.statistics(),referenceStats(sample));
  for(let j=0;j<8;j++){
    const opts={
      ...(j%2?{subject:'node-'+(rand()%19)}:{}),
      ...(j%3?{predicate:['edge','owns','knows'][rand()%3]}:{}),
      ...(j%4?{category:['eldritch','algorithms'][rand()%2]}:{}),
      minConfidence:(rand()%10)/10,
      limit:1+(rand()%16),offset:rand()%15,
    };
    check(index.query(opts),referenceQuery(sample,opts));
    const from='node-'+(rand()%19),to='node-'+(rand()%19);
    const pathOpts={predicate:['edge','owns','knows'][rand()%3],
      maxHops:rand()%6,minConfidence:(rand()%5)/10};
    const proof=index.path(from,to,pathOpts);
    validateEvidence(sample,proof,from,to,pathOpts);cases++;
  }
}
const large=Array.from({length:4096},(_,i)=>({
  subject:'cap-'+i,predicate:i%8?'implements':'depends-on',
  object:i%8?'number-array-transform':'cap-'+(i+1),
  category:'eldritch',source:'verified-experiment',confidence:1}));
const query=candidate.buildKnowledgeIndex(large);
check(query.query({subject:'cap-77'}),referenceQuery(large,{subject:'cap-77'}));
check(query.statistics().total,4096);
for(let i=0;i<40;i++)query.query({subject:'cap-77'});
const samples=[];
for(let j=0;j<7;j++){
  const started=performance.now();
  for(let i=0;i<100;i++)query.query({subject:'cap-77'});
  samples.push((performance.now()-started)/100);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases,medianMs:samples[3],samples,
  rss:process.memoryUsage().rss}));
