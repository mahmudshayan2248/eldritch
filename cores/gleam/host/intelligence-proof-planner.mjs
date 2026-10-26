// Phase 29: evidence-first, deterministic capability selection.
// The generated prover must authorize the chosen capability from durable facts.
// No unproved or budget-exhausted goal is interpreted as a successful proof.
import { listVerifiedCapabilities } from './intelligence-capability-runtime.mjs';
import { proveVerifiedGoal } from './intelligence-proof-runtime.mjs';
import { recoverDevelopment } from './intelligence-development.mjs';
import { digest, readExperiments } from './intelligence-development-memory.mjs';

const supportedGoals=Object.freeze({
  'performance-metrics':Object.freeze({
    domain:'number-array',predicate:'can-process',object:'performance-metrics',
    contract:Object.freeze({filter:'all',map:'identity',terminal:'sum',distinct:false})
  })
});
const goalName=s=>typeof s==='string'&&/^[a-z][a-z0-9:_-]{0,79}$/.test(s);
const eligible=(candidate,goal)=>candidate.contract?.domain===goal.domain&&
  Object.entries(goal.contract).every(([key,value])=>candidate.contract[key]===value);
export function planVerifiedCapability(dir,{goal='performance-metrics',
  maxCandidates=12,minConfidence=1}={}){
  if(!Object.hasOwn(supportedGoals,goal)||
     !Number.isSafeInteger(maxCandidates)||maxCandidates<1||maxCandidates>32||
     !Number.isFinite(minConfidence)||minConfidence<0||minConfidence>1)
    throw Error('Unsupported or unbounded capability planning request');
  const spec=supportedGoals[goal];
  const heads=recoverDevelopment(dir);
  if(!heads['generate-backward-chainer'])
    throw Error('Phase 29 requires an independently accepted generated proof engine');
  const available=listVerifiedCapabilities(dir,spec.domain)
    .filter(candidate=>eligible(candidate,spec))
    .sort((a,b)=>a.id.localeCompare(b.id));
  const considered=available.slice(0,maxCandidates),decisions=[];
  for(const candidate of considered){
    if(!goalName(candidate.id))throw Error('Unsafe candidate identifier');
    const result=proveVerifiedGoal(dir,{goal:{
      subject:candidate.id,predicate:spec.predicate,object:spec.object},
      options:{maxDepth:6,maxSteps:256,minConfidence}});
    const decision={id:candidate.id,proved:result.proved,
      status:result.status,sourceSha256:candidate.sha256,
      proofSourceSha256:result.sourceSha256,
      evidenceIndexes:result.sourceFactIndexes,
      confidence:result.proof?.confidence??null,
      steps:result.steps};
    if(result.proved && (result.sourceFactIndexes.length<5 ||
       result.proof?.ruleId!=='telemetry-sum-processor'))
      throw Error('Accepted proof lacks required independent evidence');
    decisions.push(decision);
  }
  const verified=decisions.filter(x=>x.proved).sort((a,b)=>
    b.confidence-a.confidence||a.steps-b.steps||a.id.localeCompare(b.id));
  const chosen=verified[0]??null;
  const exhausted=available.length>maxCandidates;
  const manifest={schema:1,goal,policy:'proof-first-confidence-steps-id',
    selected:chosen?.id??null,selectedProof:chosen,
    evaluated:decisions,eligibleCount:available.length,
    truncated:exhausted,proofRequired:true,
    experimental:true,source:'verified-persistent-experiments'};
  return {...manifest,manifestSha256:digest(JSON.stringify(manifest))};
}
