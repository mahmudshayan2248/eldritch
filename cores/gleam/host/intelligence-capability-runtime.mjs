// Execute a cryptographically verified, accepted generated capability against
// real supplied data inside Docker. Never import generated code on the host.
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync,
  chmodSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readExperiments, digest } from './intelligence-development-memory.mjs';
import { recoverDevelopment } from './intelligence-development.mjs';
import { proveVerifiedGoal } from './intelligence-proof-runtime.mjs';
import { planVerifiedCapability } from './intelligence-proof-planner.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));
const image='node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205';
const validId=s=>typeof s==='string'&&/^[a-z][a-z0-9:_-]{0,79}$/.test(s);
export function listVerifiedCapabilities(dir, domain=null){
  if(domain!==null&&!['number-array','string-array'].includes(domain))
    throw Error('Unknown capability domain');
  const heads=recoverDevelopment(dir);
  const accepted=new Map();
  for(const {event} of readExperiments(dir))if(event.type==='accepted' &&
    event.objective?.kind==='composed'&&heads[event.objective.id]?.hash===event.afterHash)
    accepted.set(event.objective.id,event);
  return [...accepted.values()].filter(e=>domain===null||e.objective.contract.domain===domain)
    .map(e=>({id:e.objective.id,contract:e.objective.contract,
      sha256:e.afterHash,behaviorCases:e.check?.cases??0}));
}
export function executeVerifiedCapability(dir,id,values){
  if(!validId(id)||!Array.isArray(values)||values.length>4096||
    !values.every(v=>typeof v==='number'?Number.isFinite(v):
      typeof v==='string'&&v.length<=1024))
    throw Error('Invalid executable capability request');
  const records=readExperiments(dir),heads=recoverDevelopment(dir);
  const event=records.map(x=>x.event).filter(e=>e.type==='accepted'&&
    e.objective?.id===id&&e.afterHash===heads[id]?.hash).at(-1);
  if(!event||event.objective?.kind!=='composed'||
    event.check?.passed!==true||event.regressionPassed!==true||
    !/^[a-f0-9]{64}$/.test(event.afterHash))
    throw Error('Capability not independently verified and accepted');
  const head=heads[id];
  if(!head?.path?.startsWith('versions/'+id+'-')||
    !/^versions\/[a-z0-9-]+-[a-f0-9]{16}\/candidate\.mjs$/.test(head.path))
    throw Error('Unsafe generated module path');
  const source=readFileSync(join(resolve(dir),head.path),'utf8');
  if(digest(source)!==head.hash)throw Error('Generated capability hash mismatch');
  const domain=event.objective.contract?.domain;
  if(!['number-array','string-array'].includes(domain)||
    values.some(x=>domain==='number-array'?typeof x!=='number':typeof x!=='string'))
    throw Error('Input values do not match verified capability domain');
  const stage=mkdtempSync(join(resolve(dir),'capability-execution-'));
  try{
    chmodSync(stage,0o755);
    const put=(name,value)=>{
      writeFileSync(join(stage,name),value,{mode:0o644});
      chmodSync(join(stage,name),0o644);
    };
    put('candidate.mjs',source);
    put('input.json',JSON.stringify({id,values}));
    copyFileSync(join(host,'evolution-fixtures/capability-runner.mjs'),
      join(stage,'runner.mjs'));
    chmodSync(join(stage,'runner.mjs'),0o644);
    const env={...process.env};
    for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS',
      'DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[key];
    const args=['--host=unix:///var/run/docker.sock','run','--rm',
      '--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
      '--pids-limit=32','--memory=128m','--memory-swap=128m','--cpus=1',
      '--user=65534:65534','--mount',
      `type=bind,src=${stage},dst=/experiment,readonly`,
      '--workdir=/experiment',image,'node','runner.mjs'];
    const result=spawnSync('docker',args,{encoding:'utf8',timeout:20000,
      maxBuffer:256000,env});
    if(result.status!==0)throw Error('Generated capability failed during isolated execution: '+
      (result.error?.message??result.stderr??'unknown').slice(0,500));
    const payload=JSON.parse(result.stdout.trim());
    if(payload?.schema!==1||payload?.objective!==id||
      !Object.hasOwn(payload,'result'))throw Error('Malformed isolated capability output');
    return {id,domain,sourceSha256:head.hash,result:payload.result,
      isolation:'docker-no-network-readonly',executed:true};
  }finally{rmSync(stage,{recursive:true,force:true});}
}
export function analyzeDevelopmentWithGeneratedCode(dir){
  // Phase 29: do not select the first matching capability before proving it.
  // When a proof engine exists, choose only a proven capability through the
  // evidence-first planner. Legacy experimental stores remain compatible.
  const proofAvailable=Boolean(recoverDevelopment(dir)['generate-backward-chainer']);
  const selection=proofAvailable?planVerifiedCapability(dir,{
    goal:'performance-metrics',minConfidence:1,maxCandidates:12}):null;
  const capabilities=listVerifiedCapabilities(dir,'number-array');
  const selected=proofAvailable
    ?capabilities.find(x=>x.id===selection.selected)
    :capabilities.find(x=>x.contract.filter==='all'&&
      x.contract.map==='identity'&&x.contract.terminal==='sum'&&
      x.contract.distinct===false);
  if(!selected)throw Error(proofAvailable
    ?'No generated telemetry reducer has independently proved eligibility'
    :'Required verified numeric reducer has not been developed');
  const reasoning=proofAvailable?proveVerifiedGoal(dir,{
    goal:{subject:selected.id,predicate:'can-process',object:'performance-metrics'},
    options:{minConfidence:1,maxDepth:6,maxSteps:256}
  }):null;
  if(reasoning&&!reasoning.proved)
    throw Error('Selected telemetry reducer lacks sourced proof of eligibility');
  const readings=readExperiments(dir).map(x=>x.event)
    .filter(x=>x.type==='accepted'&&
      Number.isFinite(x.check?.medianMs))
    .map(x=>x.check.medianMs);
  if(!readings.length)throw Error('No verified timings available');
  const executed=executeVerifiedCapability(dir,selected.id,readings);
  const baseline=readings.reduce((a,b)=>a+b,0);
  if(typeof executed.result!=='number'||!Number.isFinite(executed.result)||
    Math.abs(executed.result-baseline)>Math.max(1e-8,Math.abs(baseline)*1e-10))
    throw Error('Generated telemetry aggregation failed independent host cross-check');
  return {engine:'eldritch-generated-numeric-aggregation',
    objective:executed.id,samples:readings.length,totalMedianMs:executed.result,
    verifiedAgainstIndependentSum:true,sourceSha256:executed.sourceSha256,
    proofPlan:selection?{
      selected:selection.selected,manifestSha256:selection.manifestSha256,
      eligibleCount:selection.eligibleCount,evaluated:selection.evaluated.length,
      policy:selection.policy
    }:null,
    reasoningGate:reasoning?{
      engine:reasoning.engine,goal:reasoning.goal,
      sourceFactIndexes:reasoning.sourceFactIndexes,
      proved:reasoning.proved,sourceSha256:reasoning.sourceSha256
    }:null};
}
