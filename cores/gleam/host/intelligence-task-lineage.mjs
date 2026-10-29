// Phase 36: portable proof and dataflow lineage, verifiable without a store.
// Export is read-only. Offline verification checks hashes, ordering, binding
// provenance, source facts and arithmetic; it does not execute generated code.
import { readExperiments,digest } from './intelligence-development-memory.mjs';
import { inspectTaskBatch,auditTaskBatch } from './intelligence-task-orchestrator.mjs';
const hash=x=>digest(JSON.stringify(x));
const fail=x=>{throw Error('Lineage integrity: '+x)};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function exportTaskLineage(dir,key){
  const state=auditTaskBatch(dir,key);
  if(!state.healthy||!state.complete||state.counts.verified!==state.tasks.length)
    fail('only fully verified batches can be exported');
  const rows=readExperiments(dir);
  const registration=rows.find(row=>row.seq===state.registrationSeq);
  if(!registration||registration.event.type!=='batch-registered')fail('registration missing');
  const nodes=state.tasks.map(task=>{
    const declared=registration.event.tasks[task.index];
    const reservation=rows.find(row=>row.seq===task.reservationSeq);
    const completion=rows.find(row=>row.seq===task.terminalSeq);
    const decision=rows.find(row=>row.seq===task.decisionSeq);
    const verification=rows.find(row=>row.seq===task.verificationSeq);
    if(!reservation||!completion||!decision||!verification)fail('journal record missing');
    const values=[...declared.values,...(declared.inputFrom??[]).map(i=>state.tasks[i].result)];
    const inputHash=hash(values),outputHash=hash(task.result);
    if(decision.event.type!=='proof-decision'||
       verification.event.type!=='proof-execution-verified'||
       decision.event.inputSha256!==inputHash||
       verification.event.receipt.inputSha256!==inputHash||
       verification.event.receipt.outputSha256!==outputHash||
       completion.event.outputSha256!==outputHash)
      fail('execution evidence mismatch');
    return {
      index:task.index,dependsOn:declared.dependsOn??[],
      inputFrom:declared.inputFrom??[],literals:declared.values,
      resolvedInput:values,inputSha256:inputHash,
      result:task.result,outputSha256:outputHash,
      reservationSeq:reservation.seq,completionSeq:completion.seq,
      decisionSeq:decision.seq,verificationSeq:verification.seq,
      sourceSha256:verification.event.receipt.sourceSha256,
      proofSha256:verification.event.receipt.proofSha256,
      manifestSha256:verification.event.receipt.manifestSha256,
      evidenceIndexes:verification.event.receipt.evidenceIndexes,
      receipt:verification.event.receipt
    };
  });
  const body={schema:1,engine:'eldritch-portable-dataflow-lineage',
    key,registrationSeq:registration.seq,
    requestSha256:state.requestSha256,
    journalHead:rows.at(-1)?.hash??null,nodes};
  return {...body,rootSha256:hash(body)};
}
export function verifyTaskLineage(bundle){
  if(!bundle||bundle.schema!==1||
     bundle.engine!=='eldritch-portable-dataflow-lineage'||
     !Array.isArray(bundle.nodes)||bundle.nodes.length<1||
     bundle.nodes.length>32||!hex(bundle.rootSha256))
    fail('invalid bundle');
  const {rootSha256,...body}=bundle;
  if(hash(body)!==rootSha256)fail('root digest mismatch');
  const reconstructed=[];
  for(const node of bundle.nodes){
    const i=reconstructed.length;
    if(node.index!==i||!Array.isArray(node.dependsOn)||
       !Array.isArray(node.inputFrom)||!Array.isArray(node.literals)||
       !Array.isArray(node.resolvedInput)||node.resolvedInput.length>4096||
       node.dependsOn.some(d=>!Number.isSafeInteger(d)||d<0||d>=i)||
       new Set(node.dependsOn).size!==node.dependsOn.length||
       node.inputFrom.some(d=>!node.dependsOn.includes(d))||
       new Set(node.inputFrom).size!==node.inputFrom.length)
      fail('invalid graph or binding');
    const expected=[...node.literals,...node.inputFrom.map(d=>reconstructed[d].result)];
    if(expected.some(v=>typeof v!=='number'||!Number.isFinite(v))||
       JSON.stringify(expected)!==JSON.stringify(node.resolvedInput)||
       node.inputSha256!==hash(expected))
      fail('derived inputs differ from verified parent outputs');
    if(!Number.isFinite(node.result)||
       node.outputSha256!==hash(node.result))
      fail('output hash mismatch');
    const calculated=expected.reduce((a,b)=>a+b,0);
    if(!Number.isFinite(calculated)||
       Math.abs(calculated-node.result)>Math.max(1e-8,Math.abs(calculated)*1e-10))
      fail('independent numeric result mismatch');
    if(!Number.isSafeInteger(node.reservationSeq)||
       !Number.isSafeInteger(node.completionSeq)||
       !Number.isSafeInteger(node.decisionSeq)||
       !Number.isSafeInteger(node.verificationSeq)||
       node.reservationSeq>=node.completionSeq||
       node.decisionSeq>=node.verificationSeq||
       node.completionSeq<=node.verificationSeq||
       node.dependsOn.some(d=>reconstructed[d].completionSeq>=node.reservationSeq))
      fail('dependency or execution chronology invalid');
    const receipt=node.receipt;
    if(!receipt||receipt.verified!==true||
       receipt.isolation!=='docker-no-network-readonly'||
       receipt.inputSha256!==node.inputSha256||
       receipt.outputSha256!==node.outputSha256||
       receipt.sourceSha256!==node.sourceSha256||
       receipt.proofSha256!==node.proofSha256||
       receipt.manifestSha256!==node.manifestSha256||
       !hex(node.sourceSha256)||!hex(node.proofSha256)||
       !hex(node.manifestSha256)||
       !Array.isArray(node.evidenceIndexes)||
       node.evidenceIndexes.length<5||
       JSON.stringify(receipt.evidenceIndexes)!==JSON.stringify(node.evidenceIndexes))
      fail('execution proof receipt mismatch');
    reconstructed.push({result:node.result,completionSeq:node.completionSeq});
  }
  return {schema:1,verified:true,mode:'offline-structural-and-numeric',
    rootSha256,batchKey:bundle.key,nodes:reconstructed.length,
    outputs:reconstructed.map(n=>n.result)};
}
