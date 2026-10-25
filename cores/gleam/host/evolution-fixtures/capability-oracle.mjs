// Independent held-out evaluator for generated numeric composition contracts.
// Trusted verifier is not part of the generated source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const [kind,file]=process.argv.slice(2);
if(kind!=='composed')throw Error('Incorrect capability evaluator');
const spec=JSON.parse(readFileSync(new URL('./contract.json',import.meta.url),'utf8'));
const candidate=await import(pathToFileURL(file));
if(typeof candidate.transform!=='function')throw Error('Missing generated transform function');
const filters={
  all:x=>true,positive:x=>x>0,negative:x=>x<0,
  even:x=>Number.isInteger(x)&&!(x%2),
  odd:x=>Number.isInteger(x)&&!!(x%2),nonzero:x=>x!==0,
};
const transforms={
  identity:x=>x,absolute:x=>Math.abs(x),square:x=>Math.pow(x,2),
  double:x=>x+x,increment:x=>x+1,negate:x=>-x,
};
const ends={
  sum:a=>a.reduce((s,n)=>s+n,0),count:a=>a.length,
  min:a=>a.length?Math.min(...a):null,
  max:a=>a.length?Math.max(...a):null,
  sorted:a=>a.slice().sort((x,y)=>x-y),
  average:a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null,
};
if(!Object.hasOwn(filters,spec.filter)||
  !Object.hasOwn(transforms,spec.map)||
  !Object.hasOwn(ends,spec.terminal)||
  typeof spec.distinct!=='boolean')throw Error('Unrecognized composition contract');
function expected(values) {
  const result=[];
  for(let index=0;index<values.length;index++) {
    const v=values[index];
    if(typeof v!=='number'||!Number.isFinite(v)||!filters[spec.filter](v))continue;
    const transformed=transforms[spec.map](v);
    if(spec.distinct&&result.some(x=>Object.is(x,transformed)||x===transformed))continue;
    result.push(spec.distinct&&transformed===0?0:transformed);
  }
  return ends[spec.terminal](result);
}
const fixtures=[[],[0],[-0],[-0,0],[1],[-1],[-3,3,3],
  [1,1,2,2],[-4,-3,-2,-1,0,1,2,3,4],
  [1.5,-2.5,0.5,2],[NaN,Infinity,-Infinity,1,-1,0],
  [3,1,4,1,5,9,-2,-6],[5,5,5],[-10,-6,-2]];
let seed=0x711c11;
for(let i=0;i<128;i++) {
  const values=[],count=(i*7)%31;
  for(let j=0;j<count;j++) {
    seed=(Math.imul(seed,1103515245)+12345)>>>0;
    values.push((seed%41-20)/((j%4)+1));
  }
  fixtures.push(values);
}
let cases=0;
for(const values of fixtures){
  assert.deepEqual(candidate.transform([...values]),expected(values));
  cases++;
}
const workload=()=>candidate.transform([1,-2,3,4,3,8,-8,0,9,-3,2,-1]);
for(let i=0;i<30;i++)workload();
const samples=[];
for(let i=0;i<7;i++) {
  const start=performance.now();
  for(let k=0;k<100;k++)workload();
  samples.push((performance.now()-start)/100);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases,medianMs:samples[3],samples,
  rss:process.memoryUsage().rss}));
