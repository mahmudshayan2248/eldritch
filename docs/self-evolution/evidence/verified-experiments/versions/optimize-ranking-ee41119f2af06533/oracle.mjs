// Trusted independent evaluator. This file is never synthesized.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const [kind, file] = process.argv.slice(2);
const candidate = await import(pathToFileURL(file));
let cases = 0;
const check = (actual, expected) => { assert.deepEqual(actual, expected); cases++; };
let workload;
if (kind === 'ranking' || kind === 'refactor') {
  const ids = ['z','a','a10','a2','x:1','x-1','x_1','e','zz'];
  for (let seed=0; seed<50; seed++) {
    const actions=ids.map((id,i)=>({id,benefit:(i*seed)%7,cost:i%3,risk:(i%4)/4}));
    const expected=actions.filter(x=>x.risk<=0.5).map(x=>({id:x.id,utility:x.benefit*(1-x.risk)-x.cost,risk:x.risk}));
    expected.sort((x,y)=>y.utility-x.utility || x.id.localeCompare(y.id,'en'));
    check(candidate.chooseAction(actions,{maxRisk:0.5}).ranked,expected);
  }
  check(candidate.planObjective('c',[{id:'c',requires:['b'],cost:3},{id:'b',requires:['a'],cost:2},{id:'a',requires:[],cost:1}]).order.map(x=>x.id),['a','b','c']);
  assert.throws(()=>candidate.planObjective('a',[{id:'a',requires:['a'],cost:0}])); cases++;
  assert.throws(()=>candidate.chooseAction([{id:'bad!',benefit:1,cost:0,risk:0}])); cases++;
  const actions=Array.from({length:240},(_,i)=>({id:'x'+i,benefit:1,cost:0,risk:0}));
  workload=()=>candidate.chooseAction(actions);
} else if (kind === 'unique') {
  for (let seed=0;seed<100;seed++) {
    const values=Array.from({length:seed},(_,i)=>(i*13)%11);
    const expected=[];
    for (const value of values) if (!expected.some(x=>Object.is(x,value))) expected.push(value);
    check(candidate.unique(values),expected);
  }
  check(candidate.unique([NaN,NaN,1,1]),[NaN,1]);
  check(candidate.unique(['b','a','b']),['b','a']);
  const values=Array.from({length:4000},(_,i)=>i%1000);
  workload=()=>candidate.unique(values);
} else if (kind === 'inference') {
  const rules=[{id:'closure',when:[{subject:'$x',predicate:'edge',object:'$y'},{subject:'$y',predicate:'edge',object:'$z'}],then:{subject:'$x',predicate:'edge',object:'$z'}}];
  for(let size=2;size<9;size++) {
    const facts=Array.from({length:size-1},(_,i)=>({subject:'n'+i,predicate:'edge',object:'n'+(i+1)}));
    const result=candidate.inferFacts(facts,rules);
    for(let i=0;i<size;i++) for(let j=i+1;j<size;j++) check(result.facts.some(f=>f.subject==='n'+i && f.object==='n'+j),true);
    check(result.facts.length,size*(size-1)/2);
  }
  const facts=Array.from({length:600},(_,i)=>({subject:'n'+i,predicate:'noise',object:'unrelated'}));
  facts.push({subject:'a',predicate:'edge',object:'b'},{subject:'b',predicate:'edge',object:'c'});
  check(candidate.inferFacts(facts,rules).facts.length,603);
  workload=()=>candidate.inferFacts(facts,rules);
} else if (kind === 'graph') {
  // Independent Floyd-Warshall oracle, covering cycles and disconnected nodes.
  for(let seed=0;seed<20;seed++) {
    const edges=[]; const reach=Array.from({length:8},(_,i)=>Array.from({length:8},(_,j)=>i===j));
    for(let i=0;i<8;i++) for(let j=0;j<8;j++) if((i*17+j*7+seed)%5===0){edges.push([i,j]);reach[i][j]=true;}
    for(let k=0;k<8;k++) for(let i=0;i<8;i++) for(let j=0;j<8;j++) reach[i][j] ||= reach[i][k] && reach[k][j];
    for(let i=0;i<8;i++) for(let j=0;j<8;j++) check(candidate.reachable(edges,i,j),reach[i][j]);
  }
  workload=()=>candidate.reachable([[0,1],[1,2],[2,0]],0,3);
} else throw Error('Unknown oracle');
for(let i=0;i<30;i++) workload();
const samples=[];
for(let sample=0;sample<7;sample++) { const start=performance.now(); for(let i=0;i<100;i++) workload(); samples.push((performance.now()-start)/100); }
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases,medianMs:samples[3],samples,rss:process.memoryUsage().rss}));
