// Experimental supervisor: no writes into operational source or organism state.
import { readdirSync, readFileSync, mkdirSync, existsSync, statSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseModule, synthesize } from './intelligence-synthesis.mjs';
import { discoverCapabilityObjectives, prioritizeCapabilityObjectives } from './intelligence-capability-discovery.mjs';
import { discoverTextCapabilityObjectives } from './intelligence-text-capability.mjs';
import { syncVerifiedCapabilityKnowledge } from './intelligence-capability-memory.mjs';
import { chooseVerifiedDevelopmentObjective } from './intelligence-scheduler-runtime.mjs';
import { digest, readExperiments, recordExperiment } from './intelligence-development-memory.mjs';
import { learnedStrategies } from './intelligence-acquisition.mjs';
import { isolatedCheck } from './intelligence-experiment-isolation.mjs';
import { chooseAction, planObjective } from './intelligence-planner.mjs';
import { writeAtomicText, writeAtomicJSON, withExclusive } from './store.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));
const oracle=readFileSync(join(host,'evolution-fixtures/oracle.mjs'),'utf8');
const capabilityOracle=readFileSync(join(host,'evolution-fixtures/capability-oracle.mjs'),'utf8');
const textCapabilityOracle=readFileSync(join(host,'evolution-fixtures/text-capability-oracle.mjs'),'utf8');
const schedulerOracle=readFileSync(join(host,'evolution-fixtures/scheduler-oracle.mjs'),'utf8');
const knowledgeIndexOracle=readFileSync(join(host,'evolution-fixtures/knowledge-index-oracle.mjs'),'utf8');
const backwardOracle=readFileSync(join(host,'evolution-fixtures/backward-chain-oracle.mjs'),'utf8');
const definitions=[
  {id:'generate-unique',kind:'unique',problem:'Stable unique capability missing in experimental store',benefit:12,strategies:['broken','scan','set'],baseline:null},
  {id:'optimize-inference',kind:'inference',problem:'Reasoner scans unrelated predicates during every join',benefit:11,strategies:['predicate-index'],baseline:'intelligence-reasoner.mjs'},
  {id:'optimize-ranking',kind:'ranking',problem:'Comparator repeatedly constructs locale ordering',benefit:10,strategies:['collator','fused'],baseline:'intelligence-planner.mjs'},
  {id:'refactor-planner',kind:'refactor',problem:'Planner traversal names need explicit active-node semantics',benefit:6,strategies:['rename'],baseline:'intelligence-planner.mjs'},
  {id:'generate-reachability',kind:'graph',problem:'Missing executable graph goal-query module',benefit:9,strategies:['bfs'],baseline:null},
  {id:'generate-development-scheduler',kind:'scheduler',problem:'Development objective selection lacks experiment-history, dependency, resource and domain-coverage scheduling',benefit:7,strategies:['balanced','coverage','throughput'],baseline:null},
  {id:'generate-knowledge-index',kind:'knowledge-index',problem:'Verified acquired knowledge needs fast evidence-backed query, statistics and graph path retrieval',benefit:9,strategies:['indexed','scanning'],baseline:null},
  {id:'generate-backward-chainer',kind:'backward-chain',problem:'ELDRITCH cannot yet reason backward from a development capability goal to sourced proof premises',benefit:9.5,strategies:['indexed','scanning'],baseline:null},
  {id:'learned-unique',kind:'unique',problem:'Quadratic duplicate detection in experimental fixture',benefit:8,strategies:['set'],baseline:'evolution-fixtures/unique-scan.mjs',knowledge:true},
];
export function inspectDevelopment(dir) {
  const modules=readdirSync(host).filter(x=>x.endsWith('.mjs')).map(path=>{
    const source=readFileSync(join(host,path),'utf8');
    const tree=parseModule(source);
    return {path,hash:digest(source),bytes:Buffer.byteLength(source),imports:tree.body.filter(x=>x.type==='ImportDeclaration').map(x=>x.source.value),hasTest:existsSync(join(host,path.replace('.mjs','.test.mjs')))};
  });
  const history=readExperiments(dir), accepted=new Set(history.filter(x=>x.event.type==='accepted').map(x=>x.event.objective.id));
  const learned=learnedStrategies(dir);
  const exhausted=new Set(history.filter(x=>x.event.type==='exhausted').map(x=>x.event.id));
  const previouslyVerified=history.filter(x=>x.event.type==='accepted' && x.event.objective?.kind==='composed')
    .map(x=>x.event.objective.contract);
  const objectives=[...definitions, ...prioritizeCapabilityObjectives(
    [...discoverCapabilityObjectives({accepted,exhausted,limit:112}),
      ...discoverTextCapabilityObjectives({accepted,exhausted,limit:96})],previouslyVerified)]
    .filter(x=>!exhausted.has(x.id) && !accepted.has(x.id) && (!x.knowledge || learned.facts.some(f=>f.subject==='unique' && f.predicate==='strategy' && f.object==='set'))).map(spec=>({...spec,
    modules:spec.baseline?[spec.baseline]:[],successCriterion:['ranking','inference'].includes(spec.kind)||spec.knowledge?'Independent correctness passes and median latency improves by at least 5%':'Independent oracle passes every case and source changes',
    requiredTests:['syntax','independent-behavior','planner-core-regression'],resources:{cpu:1,memoryMb:128,timeoutMs:20000},dependencies:spec.knowledge?['select-set proof']:[],risks:['bounded template search','benchmark noise','container availability']}));
  const decision=chooseAction(objectives.map(x=>({id:x.id,benefit:x.benefit,cost:1,risk:0.1})));
  const selected=objectives.find(x=>x.id===decision.selected)??null;
  const plan=planObjective('remember',[{id:'inspect',requires:[],cost:1},{id:'generate',requires:['inspect'],cost:1},{id:'test',requires:['generate'],cost:3},{id:'integrate',requires:['test'],cost:1},{id:'remember',requires:['integrate'],cost:1}]);
  return {modules,objectives,selected,decision,plan,proofs:learned.proofs};
}
export function recoverDevelopment(dir) {
  const records=readExperiments(dir,{recoverTail:true}), heads={};
  for(const {event} of records) if(event.type==='accepted') {
    const source=readFileSync(join(dir,event.artifact,'candidate.mjs'),'utf8');
    if(digest(source)!==event.afterHash) throw Error('Accepted artifact corrupted');
    heads[event.objective.id]={hash:event.afterHash,path:join(event.artifact,'candidate.mjs'),previous:event.beforeHash};
  } else if(event.type==='rollback') {
    if(event.previous) heads[event.id]=event.previous; else delete heads[event.id];
  }
  syncVerifiedCapabilityKnowledge(dir,records);
  writeAtomicJSON(join(dir,'heads.json'),heads); return heads;
}
function diskBytes(dir) {
  let bytes=0;
  for(const entry of readdirSync(dir,{withFileTypes:true})) bytes+=entry.isDirectory()?diskBytes(join(dir,entry.name)):statSync(join(dir,entry.name)).size;
  return bytes;
}
export function runDevelopment(dir, { iterations=5, seed=2248, maxDiskMb=32, maxWallMs=240000, signal, isolation={} }={}) {
  dir=resolve(dir);
  if(!Number.isSafeInteger(iterations)||iterations<1||iterations>32||!Number.isSafeInteger(seed)||!Number.isFinite(maxDiskMb)||maxDiskMb<1||maxDiskMb>128||!Number.isFinite(maxWallMs)||maxWallMs<1000||maxWallMs>900000) throw Error('Invalid supervisor budget');
  mkdirSync(dir,{recursive:true});
  return withExclusive(dir,()=>{
    recoverDevelopment(dir);
    const start=Date.now(), outcomes=[];
    for(let iteration=0;iteration<iterations;iteration++) {
      if(signal?.aborted || Date.now()-start>maxWallMs || diskBytes(dir)>maxDiskMb*1024*1024) break;
      const inspection=inspectDevelopment(dir);
      if(!inspection.selected) break;
      const selection=chooseVerifiedDevelopmentObjective(
        dir,recoverDevelopment(dir),inspection,
        readExperiments(dir).map(record=>record.event));
      const objective=selection.selected;
      if(!objective)break;
      recordExperiment(dir,{type:'objective',objective,seed,plan:inspection.plan,
        proofs:inspection.proofs,selectionEngine:selection.engine,
        selectionEvidence:selection.evidence});
      const original=objective.baseline?readFileSync(join(host,objective.baseline),'utf8'):'';
      let winner=null;
      const rejected=new Set(readExperiments(dir).filter(x=>x.event.type==='rejected').map(x=>x.event.afterHash));
      // Seeded ordering for equivalent strategies; negative control always runs first.
      const strategies=[...objective.strategies];
      if((seed&1) && strategies.length>2) [strategies[1],strategies[2]]=[strategies[2],strategies[1]];
      for(const strategy of strategies) {
        if(signal?.aborted || Date.now()-start>maxWallMs || diskBytes(dir)>maxDiskMb*1024*1024) break;
        const candidate=synthesize(objective,original,strategy), afterHash=digest(candidate.source);
        if(rejected.has(afterHash)) continue;
        const artifact=`versions/${objective.id}-${afterHash.slice(0,16)}`, stage=join(dir,artifact);
        mkdirSync(stage,{recursive:true,mode:0o755}); chmodSync(stage,0o755);
        writeAtomicText(join(stage,'original.mjs'),original); chmodSync(join(stage,'original.mjs'),0o644);
        writeAtomicText(join(stage,'candidate.mjs'),candidate.source); chmodSync(join(stage,'candidate.mjs'),0o644);
        const selectedOracle=objective.kind==='backward-chain'?backwardOracle:
          objective.kind==='knowledge-index'?knowledgeIndexOracle:
          objective.kind==='scheduler'?schedulerOracle:
          objective.kind==='composed'
          ?(objective.contract.domain==='string-array'?textCapabilityOracle:capabilityOracle)
          :oracle;
        writeAtomicText(join(stage,'oracle.mjs'),selectedOracle);
        chmodSync(join(stage,'oracle.mjs'),0o644);
        if(objective.kind==='composed'||objective.kind==='scheduler') {
          writeAtomicJSON(join(stage,'contract.json'),
            objective.kind==='scheduler'?{policy:strategy}:objective.contract);
          chmodSync(join(stage,'contract.json'),0o644);
        }
        const diff=spawnSync('git',['diff','--no-index','--','original.mjs','candidate.mjs'],{cwd:stage,encoding:'utf8',maxBuffer:256000});
        if(diff.status!==1) throw Error('Candidate did not produce a real diff');
        writeAtomicText(join(stage,'source.diff'),diff.stdout);
        for(const file of ['intelligence-core.test.mjs','intelligence-planner.mjs','intelligence-reasoner.mjs']) {
          const content=file===objective.baseline?candidate.source:readFileSync(join(host,file),'utf8');
          writeAtomicText(join(stage,file),content); chmodSync(join(stage,file),0o644);
        }
        const check=isolatedCheck(stage,objective.kind,isolation);
        let baseline=null;
        if(check.passed && original) {
          writeAtomicText(join(stage,'candidate.mjs'),original); chmodSync(join(stage,'candidate.mjs'),0o644);
          baseline=isolatedCheck(stage,objective.kind,isolation);
          writeAtomicText(join(stage,'candidate.mjs'),candidate.source); chmodSync(join(stage,'candidate.mjs'),0o644);
        }
        // Regression is independent of candidate-specific oracle and runs on trusted host code.
        const regression=spawnSync(process.execPath,['--test',join(host,'intelligence-core.test.mjs')],{encoding:'utf8',timeout:20000,maxBuffer:256000});
        writeAtomicText(join(stage,'regression.log'),regression.stdout+regression.stderr);
        const ratio=baseline?.passed?baseline.medianMs/check.medianMs:null;
        const requiresSpeed=['ranking','inference'].includes(objective.kind)||objective.knowledge;
        const accepted=check.passed && regression.status===0 && original!==candidate.source && (!original||baseline?.passed) && (!requiresSpeed || ratio>=1.05);
        const event={type:accepted?'accepted':'rejected',objective,artifact,beforeHash:digest(original),afterHash,transformation:candidate.transformation,check,baseline,speedup:ratio,regressionPassed:regression.status===0,reason:accepted?'all acceptance gates passed':!check.passed?'independent verification failed':requiresSpeed?'insufficient measured improvement':'regression failed',seed};
        writeAtomicJSON(join(stage,'result.json'),event);
        recordExperiment(dir,event);
        if(accepted){winner=event;recoverDevelopment(dir);break;}
      }
      outcomes.push({objective:objective.id,accepted:!!winner});
      writeAtomicJSON(join(dir,'checkpoint.json'),{completed:readExperiments(dir).filter(x=>x.event.type==='objective').length,seed,outcomes});
      if(!winner) recordExperiment(dir,{type:'exhausted',id:objective.id,reason:'All bounded strategies exhausted; revise strategy registry before retry'});
    }
    return {outcomes,heads:recoverDevelopment(dir),records:readExperiments(dir).length};
  });
}
export function rollbackDevelopment(dir,id) {
  return withExclusive(dir,()=>{
    const rows=readExperiments(dir).filter(x=>x.event.type==='accepted' && x.event.objective.id===id);
    if(!rows.length) throw Error('No accepted revision');
    const prior=rows.at(-2)?.event;
    recordExperiment(dir,{type:'rollback',id,previous:prior?{hash:prior.afterHash,path:join(prior.artifact,'candidate.mjs'),previous:prior.beforeHash}:null});
    return recoverDevelopment(dir);
  });
}
