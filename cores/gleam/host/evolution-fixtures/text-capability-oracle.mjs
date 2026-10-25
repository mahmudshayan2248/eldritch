// Independent held-out oracle for executable string-array programs.
// Trusted evaluator; generated programs cannot modify this source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const [kind,file]=process.argv.slice(2);
if(kind!=='composed')throw Error('Incorrect evaluator family');
const contract=JSON.parse(readFileSync(new URL('./contract.json',import.meta.url),'utf8'));
if(contract.domain!=='string-array')throw Error('Wrong text contract domain');
const candidate=await import(pathToFileURL(file));
if(typeof candidate.transform!=='function')throw Error('Missing generated transform');
const predicates={
  all:x=>true,
  nonempty:x=>Boolean(x.length),
  'contains-a':x=>x.indexOf('a')>=0,
  'prefix-a':x=>x.indexOf('a')===0,
  'length-three':x=>x.length>=3,
  'suffix-s':x=>x.slice(-1)==='s',
};
const converters={
  identity:x=>x,
  lowercase:x=>x.toLowerCase(),
  uppercase:x=>x.toUpperCase(),
  trim:x=>x.trim(),
  reverse:x=>[...x].reverse().join(''),
};
const finishes={
  count:a=>a.length,
  sorted:a=>a.slice().sort(),
  joined:a=>a.join('|'),
  first:a=>a.length?a[0]:null,
  last:a=>a.length?a[a.length-1]:null,
};
if(!Object.hasOwn(predicates,contract.filter)||
  !Object.hasOwn(converters,contract.map)||
  !Object.hasOwn(finishes,contract.terminal)||
  typeof contract.distinct!=='boolean')
  throw Error('Unrecognized textual contract');
function reference(values){
  const result=[];
  for(const value of values){
    if(typeof value!=='string'||!predicates[contract.filter](value))continue;
    const converted=converters[contract.map](value);
    if(contract.distinct&&result.includes(converted))continue;
    result.push(converted);
  }
  return finishes[contract.terminal](result);
}
const fixtures=[[],[''],['a'],['A'],['abc','ABC','abc'],
  ['  a  ','a',' a','a '],['a','z','b'],['cat','CAT','cat'],
  ['apple','zebra','sea','bananas',''],['S','s','sea','s'],
  ['é','ß','A','a'],['','   ',' '],['xy','xyz','xyy','yyy']];
let seed=0x7a1e3;
const tokens=['a','B','cat','CAT','sea','s','axes','  x ','','yellow','abc','aBC','é'];
for(let i=0;i<128;i++){
  const values=[];
  for(let j=0;j<(i*7)%27;j++){
    seed=(Math.imul(seed,1103515245)+12345)>>>0;
    values.push(tokens[seed%tokens.length]);
  }
  fixtures.push(values);
}
let cases=0;
for(const values of fixtures){
  assert.deepEqual(candidate.transform([...values]),reference(values));
  cases++;
}
const workload=()=>candidate.transform([' hello ','Apple','apple','sea','A','  ','cab','cat']);
for(let i=0;i<30;i++)workload();
const samples=[];
for(let i=0;i<7;i++){
  const start=performance.now();
  for(let j=0;j<100;j++)workload();
  samples.push((performance.now()-start)/100);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases,medianMs:samples[3],samples,rss:process.memoryUsage().rss}));
