// Phase 30: durable, replayable decisions for real proof-guided execution.
// The decision is recorded before execution, then checked against a fresh
// independent proof and the exact accepted capability source hash.
import { readExperiments, recordExperiment, digest } from './intelligence-development-memory.mjs';
import { withExclusive } from './store.mjs';
import { planVerifiedCapability } from './intelligence-proof-planner.mjs';
import { listVerifiedCapabilities, executeVerifiedCapability } from './intelligence-capability-runtime.mjs';

const stable=value=>JSON.stringify(value);
const validInputs=values=>Array.isArray(values)&&values.length<=4096&&
  values.every(x=>typeof x==='number'&&Number.isFinite(x));
const receipt=(plan,inputHash,execution)=>({
  schema:1,goal:plan.goal,manifestSha256:plan.manifestSha256,
  selected:plan.selected,sourceSha256:plan.selectedProof.sourceSha256,
  proofSha256:plan.selectedProof.proofSourceSha256,
  evidenceIndexes:plan.selectedProof.evidenceIndexes,
  inputSha256:inputHash,outputSha256:digest(stable(execution.result)),
  isolation:execution.isolation,verified:true
});
export function executeProofGuidedTask(dir,values,{goal='performance-metrics'}={}){
  if(!validInputs(values))throw Error('Invalid bounded numeric task inputs');
  // Exclusive journal lock prevents simultaneous decisions racing against
  // different accepted heads. Generated code is never executed on the host.
  return withExclusive(dir,()=>{
    const plan=planVerifiedCapability(dir,{goal,maxCandidates:12,minConfidence:1});
    if(plan.truncated)throw Error('Capability search truncated: refuse unverified selection');
    if(!plan.selected||!plan.selectedProof?.proved)
      throw Error('No independently proven capability available');
    const source=listVerifiedCapabilities(dir,'number-array')
      .find(x=>x.id===plan.selected);
    if(!source||source.sha256!==plan.selectedProof.sourceSha256)
      throw Error('Selected capability source changed after proof');
    const inputHash=digest(stable(values));
    const decision={schema:1,goal,plan,selected:plan.selected,
      inputSha256:inputHash,sourceSha256:source.sha256};
    const before=recordExperiment(dir,{type:'proof-decision',...decision});
    let execution;
    try{
      execution=executeVerifiedCapability(dir,plan.selected,values);
      if(execution.sourceSha256!==source.sha256||
         typeof execution.result!=='number'||
         !Number.isFinite(execution.result))
        throw Error('Generated capability returned invalid execution');
      // Phase 30's supported goal is numerical telemetry sum.
      const independent=values.reduce((a,b)=>a+b,0);
      if(Math.abs(execution.result-independent)>
         Math.max(1e-8,Math.abs(independent)*1e-10))
        throw Error('Generated result failed independent numeric verification');
    }catch(error){
      recordExperiment(dir,{type:'proof-execution-failed',
        decisionSeq:before.seq,selected:plan.selected,
        reason:String(error?.message??error).slice(0,512)});
      throw error;
    }
    const verified=receipt(plan,inputHash,execution);
    const after=recordExperiment(dir,{type:'proof-execution-verified',
      decisionSeq:before.seq,receipt:verified});
    return {schema:1,goal,selected:plan.selected,result:execution.result,
      decisionSeq:before.seq,verificationSeq:after.seq,
      manifestSha256:plan.manifestSha256,receipt:verified};
  });
}
export function auditProofGuidedTask(dir,decisionSeq){
  if(!Number.isSafeInteger(decisionSeq)||decisionSeq<1)
    throw Error('Invalid proof decision sequence');
  const rows=readExperiments(dir);
  const row=rows.find(x=>x.seq===decisionSeq);
  if(row?.event?.type!=='proof-decision')
    throw Error('Proof decision not found');
  const completion=rows.find(x=>x.event.type==='proof-execution-verified'&&
    x.event.decisionSeq===decisionSeq);
  if(!completion)throw Error('Proof decision has no verified execution receipt');
  const event=row.event,verified=completion.event.receipt;
  if(event.plan.manifestSha256!==digest(stable((()=>{
    const {manifestSha256,...manifest}=event.plan;
    return manifest;
  })()))||event.plan.selected!==event.selected||
     event.plan.selectedProof?.proved!==true||
     event.plan.selectedProof.sourceSha256!==event.sourceSha256||
     verified.manifestSha256!==event.plan.manifestSha256||
     verified.sourceSha256!==event.sourceSha256||
     verified.inputSha256!==event.inputSha256||
     verified.selected!==event.selected||
     verified.verified!==true)
    throw Error('Proof decision receipt integrity failure');
  // Revalidate against the *current* accepted capability and proof. An old
  // receipt remains historical evidence, not authorization after revocation.
  const current=planVerifiedCapability(dir,{goal:event.goal});
  return {schema:1,decisionSeq,verificationSeq:completion.seq,
    historicalVerified:true,currentAuthorized:current.selected===event.selected&&
      current.selectedProof?.sourceSha256===event.sourceSha256&&
      current.manifestSha256===event.plan.manifestSha256,
    receipt:verified};
}
