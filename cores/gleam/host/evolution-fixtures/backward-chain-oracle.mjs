// Independently implemented Phase 28 proof oracle: grounded forward closure,
// source-index proof checking, negative cases and deterministic random corpus.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
const [kind,file]=process.argv.slice(2);
if(kind!=='backward-chain')throw Error('Invalid proof oracle contract');
const candidate=await import(pathToFileURL(file));
if(typeof candidate.proveGoal!=='function')throw Error('Generated proveGoal missing');
const A=(subject,predicate,object)=>({subject,predicate,object});
const R=(id,when,then)=>({id,when,then});
const rules=[
  R('approved-telemetry',[
    A('$cap','implements','number-array-transform'),
    A('$cap','filters','all'),
    A('$cap','maps','identity'),
    A('$cap','aggregates','sum'),
    A('$cap','distinct','disabled'),
  ],A('$cap','eligible-for','telemetry-sum')),
  R('can-use-metrics',[
    A('$cap','eligible-for','telemetry-sum')
  ],A('$cap','can-process','performance-metrics')),
];
const keys=['subject','predicate','object'];
const name=x=>typeof x==='string'&&/^[a-z][a-z0-9:_-]{0,79}$/.test(x);
const serialize=x=>JSON.stringify([x.subject,x.predicate,x.object]);
const substitute=(atom,bindings)=>Object.fromEntries(keys.map(key=>
  [key,atom[key].startsWith('$')?bindings[atom[key]]:atom[key]]));
const headMatch=(head,goal)=>{
  const binds={};
  for(const k of keys){
    if(head[k].startsWith('$')){
      if(binds[head[k]]!==undefined&&binds[head[k]]!==goal[k])return null;
      binds[head[k]]=goal[k];
    }else if(head[k]!==goal[k])return null;
  }
  return binds;
};
function independentClosure(facts,ruleSet,confidence=0){
  const known=new Set(facts.filter(x=>(x.confidence??1)>=confidence).map(serialize));
  const nouns=new Set(facts.flatMap(x=>[x.subject,x.object]));
  for(let round=0;round<16;round++){
    let changes=0;
    for(const rule of ruleSet){
      const variables=[...new Set(Object.values(rule.then).filter(x=>x.startsWith('$')))];
      if(variables.length>1)continue;
      for(const entity of variables.length?[...nouns]:['']){
        const binds=Object.fromEntries(variables.map(variable=>[variable,entity]));
        if(!rule.when.every(p=>known.has(serialize(substitute(p,binds)))))continue;
        const key=serialize(substitute(rule.then,binds));
        if(!known.has(key)){known.add(key);changes++;}
      }
    }
    if(changes===0)break;
  }
  return known;
}
function checkProof(result,facts,ruleSet,goal,minConfidence=0){
  assert.equal(result.schema,1);
  assert.equal(result.engine,'eldritch-generated-backward-chainer');
  assert.deepEqual(result.goal,goal);
  assert.equal(result.proved,result.status==='proved');
  assert(result.steps<=result.limits.maxSteps);
  let inspected=0;
  const validate=(node,expected,depth)=>{
    inspected++;
    assert(inspected<300,'Unbounded returned proof');
    assert(depth<=result.limits.maxDepth);
    assert.deepEqual(node.goal,expected);
    assert(node.confidence>=minConfidence&&node.confidence<=1);
    if(node.type==='fact'){
      assert(Number.isInteger(node.index)&&node.index>=0&&node.index<facts.length);
      assert.deepEqual(node.fact,facts[node.index],'Proof fact must be actual sourced fact');
      assert.equal(serialize(node.fact),serialize(expected));
      assert.equal(node.confidence,node.fact.confidence??1);
      return node.confidence;
    }
    assert.equal(node.type,'rule');
    const rule=ruleSet.find(r=>r.id===node.ruleId);
    assert(rule,'Unknown proof rule');
    const matched=headMatch(rule.then,expected);
    assert(matched,'Invalid head unification');
    assert.deepEqual(node.bindings,matched);
    assert.equal(node.premises.length,rule.when.length);
    const confidences=rule.when.map((premise,i)=>
      validate(node.premises[i],substitute(premise,matched),depth+1));
    assert.equal(node.confidence,Math.min(...confidences));
    return node.confidence;
  };
  if(result.proved)validate(result.proof,goal,0);
  else assert.equal(result.proof,null);
}
let checked=0;
function verify(facts,ruleSet,goal,options={},expected=null){
  const result=candidate.proveGoal(facts,ruleSet,goal,options);
  checkProof(result,facts,ruleSet,goal,options.minConfidence??0);
  const truth=independentClosure(facts,ruleSet,options.minConfidence??0).has(serialize(goal));
  if(expected!==null)assert.equal(truth,expected);
  if(result.status!=='budget-exhausted')
    assert.equal(result.proved,truth,'Backward chain disagrees with independent forward closure');
  checked++;
  return result;
}
const target=A('cap-100','can-process','performance-metrics');
const supported=[
  A('cap-100','implements','number-array-transform'),
  A('cap-100','filters','all'),
  A('cap-100','maps','identity'),
  A('cap-100','aggregates','sum'),
  A('cap-100','distinct','disabled'),
].map((f,i)=>({...f,confidence:1,source:'verified-experiment',sourceHash:'a'.repeat(64)}));
const correct=verify(supported,rules,target,{},true);
assert.equal(correct.proof.type,'rule');checked++;
assert.equal(correct.proof.premises[0].type,'rule');checked++;
assert.equal(correct.proof.premises[0].premises.length,5);checked++;
verify(supported.slice(0,4),rules,target,{},false);
verify(supported.map(f=>({...f,confidence:0.45})),rules,target,{minConfidence:0.8},false);
verify(supported,rules,A('cap-100','not-provable','missing'),{},false);
const direct=verify(supported,rules,A('cap-100','maps','identity'),{},true);
assert.equal(direct.proof.type,'fact');checked++;
verify(supported,rules,target,{maxDepth:0},true);
verify(supported,rules,target,{maxDepth:1},true);
assert.throws(()=>candidate.proveGoal(supported,rules,target,{maxDepth:100}));checked++;
assert.throws(()=>candidate.proveGoal(supported,rules,target,{maxSteps:0}));checked++;
assert.throws(()=>candidate.proveGoal(supported,rules,A('bad space','x','y')));checked++;
assert.throws(()=>candidate.proveGoal(supported,[R('invalid',[A('$cap','maps','$unbound')],A('$cap','ready','yes'))],target));checked++;
assert.throws(()=>candidate.proveGoal(supported,[rules[0],rules[0]],target));checked++;
const cyclic=[R('cycle',[A('$x','loop','yes')],A('$x','loop','yes'))];
verify([],cyclic,A('cap-100','loop','yes'),{},false);
verify([A('cap-100','loop','yes')],cyclic,A('cap-100','loop','yes'),{},true);
let seed=0x286ad41;
const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
for(let scenario=0;scenario<160;scenario++){
  const facts=[];
  for(let c=0;c<14;c++){
    const id='cap-'+c;
    const parts=['implements','filters','maps','aggregates','distinct'];
    const objects=['number-array-transform','all','identity','sum','disabled'];
    for(let i=0;i<parts.length;i++){
      const value=rand();
      if(value%5===0)continue;
      facts.push({...A(id,parts[i],objects[i]),confidence:value%7===0?0.3:1,
        source:'verified-experiment',sourceHash:'b'.repeat(64)});
    }
    facts.push(A(id,'implements','irrelevant-transform'));
  }
  for(let i=0;i<9;i++){
    const id='cap-'+rand()%14;
    verify(facts,rules,A(id,'can-process','performance-metrics'),
      {minConfidence:(i%3)?0:0.8});
    verify(facts,rules,A(id,'eligible-for','telemetry-sum'),{});
  }
}
const mass=Array.from({length:3000},(_,i)=>({...A('cap-'+i,'implements','other'),
  confidence:1,source:'verified-experiment'}));
const big=verify([...mass,...supported],rules,target,{},true);
assert(big.steps<=24);checked++;
for(let k=0;k<50;k++)candidate.proveGoal(supported,rules,target);
const samples=[];
for(let i=0;i<7;i++){
  const start=performance.now();
  for(let j=0;j<100;j++)candidate.proveGoal(supported,rules,target);
  samples.push((performance.now()-start)/100);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases:checked,medianMs:samples[3],
  samples,rss:process.memoryUsage().rss}));
