// Trusted independent behavioral oracle for the synthesized scheduler.
// Runs only inside the existing read-only, network-disabled experiment container.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
const [kind,file]=process.argv.slice(2);
if(kind!=='scheduler')throw Error('Wrong scheduling verification kind');
const {policy:requested}=JSON.parse(readFileSync(new URL('./contract.json',import.meta.url),'utf8'));
const settings={
  balanced:{novelty:2.4,failures:0.75,dependency:0.9},
  coverage:{novelty:6,failures:0.6,dependency:1.2},
  throughput:{novelty:0.8,failures:1.5,dependency:0.4},
};
if(!Object.hasOwn(settings,requested))throw Error('Unknown contract policy');
const weights=settings[requested];
const candidate=await import(pathToFileURL(file));
if(typeof candidate.scheduleObjectives!=='function')throw Error('Missing scheduling implementation');
const truth=(objectives,events,options)=>{
  const accepted=new Set(),exhausted=new Set(),domains={},failed={};
  for(const event of events){
    const id=event.objective?.id??event.id;
    if(event.type==='accepted'){
      accepted.add(id);
      const group=event.objective.contract?.domain??'system';
      domains[group]=(domains[group]??0)+1;
    } else if(event.type==='exhausted')exhausted.add(id);
    else if(event.type==='rejected')failed[id]=(failed[id]??0)+1;
  }
  const found=[],skipped=[];
  for(const item of objectives){
    const depends=item.requires??[];
    const missing=depends.filter(id=>!accepted.has(id));
    let reason=null;
    if(accepted.has(item.id))reason='accepted';
    else if(exhausted.has(item.id))reason='exhausted';
    else if(missing.length)reason='dependencies';
    else if((item.risk??0.1)>options.maxRisk)reason='risk';
    if(reason){
      skipped.push({id:item.id,reason,...(reason==='dependencies'?{missing}:{})});
      continue;
    }
    const domain=item.contract?.domain??'system';
    const retry=failed[item.id]??0;
    found.push({id:item.id,
      score:Math.round((item.benefit*(1-(item.risk??0.1))-(item.cost??1)+
        weights.novelty/(1+(domains[domain]??0))-
        weights.failures*retry+weights.dependency*depends.length)*1e9)/1e9,
      domain,attempts:retry,risk:item.risk??0.1,cost:item.cost??1,
      cpu:item.resources?.cpu??1,memoryMb:item.resources?.memoryMb??128});
  }
  found.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id,'en'));
  const queue=[];let cpuUsed=0,peakMemory=0;
  for(const x of found){
    if(queue.length>=options.maxBatch)break;
    if(x.cpu>options.cpuBudget||x.memoryMb>options.memoryMb||
      x.cpu+cpuUsed>options.cpuBudget){
      skipped.push({id:x.id,reason:'resource-budget'});
      continue;
    }
    queue.push(x);cpuUsed+=x.cpu;peakMemory=Math.max(peakMemory,x.memoryMb);
  }
  return {schema:1,engine:'eldritch-generated-development-scheduler',
    policy:requested,selected:queue[0]?.id??null,queue,skipped,
    resources:{cpuUsed,peakMemory},
    summary:{submitted:objectives.length,eligible:found.length,
      scheduled:queue.length,skipped:skipped.length}};
};
const limits={maxBatch:4,maxRisk:0.75,cpuBudget:4,memoryMb:512};
const direct=[
  {id:'gather',benefit:10,resources:{cpu:2,memoryMb:128}},
  {id:'analyze',benefit:20,requires:['gather']},
  {id:'danger',benefit:70,risk:0.95},
  {id:'scan',benefit:9,contract:{domain:'string-array'}},
  {id:'small',benefit:5,resources:{cpu:8,memoryMb:128}},
];
const events=[
  {type:'accepted',objective:{id:'gather',contract:{domain:'system'}}},
  {type:'accepted',objective:{id:'old-numeric',contract:{domain:'number-array'}}},
  {type:'rejected',objective:{id:'scan'}},
];
let cases=0;
function verify(objectives,events,options){
  assert.deepEqual(candidate.scheduleObjectives(objectives,events,options),
    truth(objectives,events,options));cases++;
}
verify(direct,events,limits);
assert.equal(candidate.scheduleObjectives(direct,events,limits).selected,'analyze');cases++;
assert.throws(()=>candidate.scheduleObjectives([{id:'invalid id',benefit:1}],[],limits));cases++;
assert.throws(()=>candidate.scheduleObjectives([{id:'same',benefit:1},{id:'same',benefit:1}],[],limits));cases++;
assert.throws(()=>candidate.scheduleObjectives([],[],{maxBatch:1000}));cases++;
assert.throws(()=>candidate.scheduleObjectives([],[],{cpuBudget:0}));cases++;
let state=0xdace551;
function next(){state=(Math.imul(state,1664525)+1013904223)>>>0;return state;}
const domains=['number-array','string-array','system'];
for(let scenario=0;scenario<160;scenario++){
  const count=6+(next()%18),objectives=[],history=[];
  for(let i=0;i<count;i++){
    const id='job-'+i,r=next();
    objectives.push({id,benefit:r%31,
      cost:(r%3)/2,risk:(r%10)/10,
      contract:{domain:domains[r%3]},
      resources:{cpu:1+(r%3),memoryMb:64*(1+(r%4))},
      requires:i&&r%6===0?['job-'+(i-1)]:[]});
    if(r%9===0)history.push({type:'accepted',objective:{id,contract:{domain:domains[r%3]}}});
    if(r%11===0)history.push({type:'rejected',objective:{id}});
    if(r%17===0)history.push({type:'exhausted',id});
  }
  verify(objectives,history,{maxBatch:1+next()%9,maxRisk:(5+next()%6)/10,
    cpuBudget:4+next()%12,memoryMb:256+next()%10*128});
}
const workload=()=>candidate.scheduleObjectives(direct,events,limits);
for(let i=0;i<25;i++)workload();
const samples=[];
for(let i=0;i<7;i++){
  const started=performance.now();
  for(let j=0;j<100;j++)workload();
  samples.push((performance.now()-started)/100);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({passed:true,cases,medianMs:samples[3],
  samples,rss:process.memoryUsage().rss}));
