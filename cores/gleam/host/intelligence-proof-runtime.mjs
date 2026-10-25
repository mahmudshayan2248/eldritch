// Phase 28: use a VERIFIED self-generated backward-chaining program on
// ELDRITCH's ACTUAL persistent knowledge, and independently check every proof.
// Generated code runs only in a read-only, networkless Docker container.
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync,
  chmodSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest, readExperiments } from './intelligence-development-memory.mjs';
import { recoverDevelopment } from './intelligence-development.mjs';
import { knowledgeGraph } from './intelligence-acquisition.mjs';

const host=fileURLToPath(new URL('.',import.meta.url));
const engineId='generate-backward-chainer';
const image='node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205';
const fields=['subject','predicate','object'];
const validName=value=>typeof value==='string'&&/^[a-z][a-z0-9:_-]{0,79}$/.test(value);
const isAtom=atom=>atom&&fields.every(key=>validName(atom[key]));
const factKey=atom=>JSON.stringify(fields.map(key=>atom[key]));
const makeAtom=(subject,predicate,object)=>({subject,predicate,object});
const rule=(id,when,then)=>({id,when,then});

export const developmentProofRules=Object.freeze([
  rule('telemetry-sum-ready',[
    makeAtom('$cap','implements','number-array-transform'),
    makeAtom('$cap','filters','all'),
    makeAtom('$cap','maps','identity'),
    makeAtom('$cap','aggregates','sum'),
    makeAtom('$cap','distinct','disabled'),
  ],makeAtom('$cap','eligible-for','telemetry-sum')),
  rule('telemetry-sum-processor',[
    makeAtom('$cap','eligible-for','telemetry-sum'),
  ],makeAtom('$cap','can-process','performance-metrics')),
]);

function independentlyVerify(facts,rules,goal,result,options) {
  if(result?.schema!==1 ||
     result.engine!=='eldritch-generated-backward-chainer' ||
     !isAtom(result.goal)||factKey(result.goal)!==factKey(goal) ||
     !Number.isSafeInteger(result.steps)||result.steps<1||
     result.steps>(options.maxSteps??4096)||
     !['proved','unproved','budget-exhausted'].includes(result.status)||
     result.proved!==(result.status==='proved')||
     result.proof===undefined)
    throw Error('Generated proof response invalid');
  const minConfidence=options.minConfidence??0;
  let visitedNodes=0;
  const verify=(node,expected,depth)=>{
    if(++visitedNodes>512 || depth>(options.maxDepth??8)||
       !isAtom(node?.goal)||factKey(node.goal)!==factKey(expected)||
       !Number.isFinite(node.confidence)||node.confidence<minConfidence||
       node.confidence>1)
      throw Error('Unsound generated proof node');
    if(node.type==='fact'){
      const i=node.index;
      if(!Number.isInteger(i)||i<0||i>=facts.length||
         JSON.stringify(node.fact)!==JSON.stringify(facts[i])||
         factKey(node.fact)!==factKey(expected)||
         node.confidence!==(node.fact.confidence??1))
        throw Error('Generated proof cites a nonexistent or incorrect fact');
      return [i];
    }
    if(node.type!=='rule'||!Array.isArray(node.premises))
      throw Error('Unknown generated proof step');
    const found=rules.find(x=>x.id===node.ruleId);
    if(!found||node.premises.length!==found.when.length)
      throw Error('Incorrect generated proof rule expansion');
    const bindings={};
    for(const field of fields){
      const term=found.then[field],value=expected[field];
      if(term.startsWith('$')){
        if(bindings[term]!==undefined&&bindings[term]!==value)
          throw Error('Invalid generated rule unification');
        bindings[term]=value;
      }else if(term!==value)throw Error('Rule head does not prove requested goal');
    }
    if(JSON.stringify(node.bindings)!==JSON.stringify(bindings))
      throw Error('Generated rule binding mismatch');
    const indexes=[],confidences=[];
    for(let i=0;i<found.when.length;i++){
      const premise=Object.fromEntries(fields.map(field=>{
        const variable=found.when[i][field];
        return [field,variable.startsWith('$')?bindings[variable]:variable];
      }));
      if(!isAtom(premise))throw Error('Unbound generated premise');
      indexes.push(...verify(node.premises[i],premise,depth+1));
      confidences.push(node.premises[i].confidence);
    }
    if(node.confidence!==Math.min(...confidences))
      throw Error('Generated confidence does not follow premises');
    return indexes;
  };
  if(!result.proved) {
    if(result.proof!==null)throw Error('Unproved goal returned a proof');
    return [];
  }
  return [...new Set(verify(result.proof,goal,0))];
}

export function proveVerifiedGoal(dir,request) {
  if(!request||typeof request!=='object'||Array.isArray(request)||
     Buffer.byteLength(JSON.stringify(request))>65536||!isAtom(request.goal))
    throw Error('Invalid requested proof goal');
  const options=request.options??{};
  const rules=request.rules??developmentProofRules;
  if(!options||typeof options!=='object'||Array.isArray(options)||
     !Array.isArray(rules)||rules.length>64)
    throw Error('Invalid proof rules or budget');
  const store=resolve(dir),records=readExperiments(store),heads=recoverDevelopment(store);
  const head=heads[engineId];
  const accepted=records.map(record=>record.event).filter(event=>
    event.type==='accepted'&&event.objective?.id===engineId&&
    event.objective.kind==='backward-chain'&&
    event.check?.passed===true&&event.regressionPassed===true&&
    event.afterHash===head?.hash).at(-1);
  if(!accepted||!head||
     !/^versions\/generate-backward-chainer-[a-f0-9]{16}\/candidate\.mjs$/.test(head.path)||
     !/^[a-f0-9]{64}$/.test(head.hash))
    throw Error('No independently accepted backward-chaining engine available');
  const source=readFileSync(join(store,head.path),'utf8');
  if(digest(source)!==head.hash)
    throw Error('Verified backward-chaining source corrupted');
  const facts=knowledgeGraph(store).facts;
  if(!Array.isArray(facts)||facts.length>16384)
    throw Error('Verified fact budget exceeded');
  const stage=mkdtempSync(join(store,'proof-query-'));
  try{
    chmodSync(stage,0o755);
    const put=(filename,value)=>{
      writeFileSync(join(stage,filename),value,{mode:0o644});
      chmodSync(join(stage,filename),0o644);
    };
    put('candidate.mjs',source);
    put('input.json',JSON.stringify({facts,rules,goal:request.goal,options}));
    copyFileSync(join(host,'evolution-fixtures/backward-chain-runner.mjs'),
      join(stage,'runner.mjs'));
    chmodSync(join(stage,'runner.mjs'),0o644);
    const env={...process.env};
    for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS',
      'DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[key];
    const args=['--host=unix:///var/run/docker.sock','run','--rm',
      '--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--pids-limit=32',
      '--memory=192m','--memory-swap=192m','--cpus=1',
      '--user=65534:65534','--mount',
      'type=bind,src='+stage+',dst=/experiment,readonly',
      '--workdir=/experiment',image,'node','--max-old-space-size=96','runner.mjs'];
    const result=spawnSync('docker',args,{encoding:'utf8',
      timeout:20000,maxBuffer:1048576,env});
    if(result.status!==0)
      throw Error('Generated backward-chain execution failed: '+
        (result.error?.message??result.stderr??'unknown').slice(0,500));
    const report=JSON.parse(result.stdout.trim());
    const factIndexes=independentlyVerify(facts,rules,request.goal,report,options);
    return {...report,
      engine:'docker-verified-generated-backward-chainer',
      verifiedAgainstPersistentFacts:true,
      sourceSha256:head.hash,sourceFactIndexes:factIndexes,
      isolation:'docker-no-network-readonly'};
  } finally {rmSync(stage,{recursive:true,force:true});}
}

export function auditDevelopmentReasoning(dir) {
  const graph=knowledgeGraph(dir);
  const required=[
    ['implements','number-array-transform'],
    ['filters','all'],['maps','identity'],
    ['aggregates','sum'],['distinct','disabled'],
  ];
  const candidate=graph.facts.find(fact=>fact.predicate==='implements'&&
    fact.object==='number-array-transform'&&fact.source==='verified-experiment'&&
    required.every(([predicate,object])=>graph.facts.some(other=>
      other.subject===fact.subject&&other.predicate===predicate&&
      other.object===object&&other.source==='verified-experiment'&&
      (other.confidence??1)===1)));
  if(!candidate)throw Error('No verified telemetry-sum module for proof audit');
  const result=proveVerifiedGoal(dir,{goal:makeAtom(candidate.subject,
    'can-process','performance-metrics'),options:{minConfidence:1,maxDepth:6}});
  if(!result.proved||result.status!=='proved'||result.sourceFactIndexes.length!==5||
     result.proof?.ruleId!=='telemetry-sum-processor')
    throw Error('Generated backward-chaining engine failed a practical development goal');
  return {engine:result.engine,goal:result.goal,proved:result.proved,
    inferenceSteps:result.steps,ruleLayers:2,sourceFactIndexes:result.sourceFactIndexes,
    persistentFacts:graph.facts.length,
    verifiedAgainstPersistentFacts:result.verifiedAgainstPersistentFacts,
    sourceSha256:result.sourceSha256};
}
