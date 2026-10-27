// Phase 35: typed, bounded, deterministic numeric DAG dataflow.
// These bindings are explicit: dependency edges alone never copy outputs.
import { digest } from './intelligence-development-memory.mjs';
const sha=x=>digest(JSON.stringify(x));
export function validateTaskBindings(tasks){
  if(!Array.isArray(tasks)||tasks.length<1||tasks.length>32)
    throw Error('Invalid dataflow graph');
  let bindings=0;
  return tasks.map((task,index)=>{
    const refs=task.inputFrom??[];
    if(!Array.isArray(refs)||refs.length>32||
       refs.some(ref=>!Number.isSafeInteger(ref)||ref<0||ref>=index||
         !(task.dependsOn??[]).includes(ref))||
       new Set(refs).size!==refs.length)
      throw Error('Invalid inputFrom: each binding must cite a prior explicit dependency');
    bindings+=refs.length;
    if(bindings>256)throw Error('Dataflow binding budget exceeded');
    if(task.values.length+refs.length>4096)
      throw Error('Resolved dataflow input capacity exceeded');
    return [...refs];
  });
}
export function resolveTaskInputs(task,index,states){
  if(!task||!Array.isArray(states)||!Array.isArray(task.values)||
     !Number.isSafeInteger(index)||index<0||index>=states.length)
    throw Error('Invalid dataflow resolution request');
  const references=task.inputFrom??[];
  if(!Array.isArray(references)||references.some(ref=>!Number.isInteger(ref)||
     ref<0||ref>=index||!(task.dependsOn??[]).includes(ref)))
    throw Error('Invalid dataflow reference');
  const provenance=references.map(ref=>{
    const parent=states[ref];
    if(parent?.status!=='verified'||!Number.isFinite(parent.result)||
       !Number.isSafeInteger(parent.verificationSeq)||
       !Number.isSafeInteger(parent.terminalSeq))
      throw Error('Dataflow predecessor lacks verified numeric output');
    return {taskIndex:ref,value:parent.result,outputSha256:sha(parent.result),
      verificationSeq:parent.verificationSeq,terminalSeq:parent.terminalSeq};
  });
  const values=[...task.values,...provenance.map(p=>p.value)];
  if(values.length>4096||values.some(v=>typeof v!=='number'||!Number.isFinite(v)))
    throw Error('Resolved dataflow input invalid or exceeds numerical bounds');
  return {schema:1,index,values,provenance,inputSha256:sha(values),
    provenanceSha256:sha(provenance),bindings:provenance.length};
}
export function auditTaskInputBinding(task,index,states,reservation){
  const calculated=resolveTaskInputs(task,index,states);
  if(!reservation||reservation.resolvedInputSha256!==calculated.inputSha256||
     reservation.provenanceSha256!==calculated.provenanceSha256||
     reservation.bindings!==calculated.bindings)
    throw Error('Dataflow reservation does not match independently reconstructed sources');
  return calculated;
}
