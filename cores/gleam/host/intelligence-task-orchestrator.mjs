// Phase 33: durable, resumable, idempotency-keyed multi-task orchestration.
// Each item is reserved BEFORE any generated-code execution. A crash after
// reservation never causes automatic replay: uncertain work is quarantined.
// Only never-started items are eligible for subsequent execution.
import { withExclusive } from './store.mjs';
import { readExperiments, recordExperiment, digest } from './intelligence-development-memory.mjs';
import { executeProofGuidedTask, auditProofGuidedTask } from './intelligence-proof-execution.mjs';
import { auditExecutionLedger } from './intelligence-execution-ledger.mjs';
import { validateTaskGraph,scheduleTaskGraph,auditTaskGraph } from './intelligence-task-graph.mjs';
import { validateTaskBindings,resolveTaskInputs,auditTaskInputBinding } from './intelligence-task-dataflow.mjs';

const validKey=x=>typeof x==='string'&&/^[a-z][a-z0-9:_-]{7,79}$/.test(x);
const validBatch=x=>x&&typeof x==='object'&&!Array.isArray(x)&&
  validKey(x.key)&&Array.isArray(x.tasks)&&x.tasks.length>=1&&x.tasks.length<=32&&
  x.tasks.every(task=>task&&typeof task==='object'&&!Array.isArray(task)&&
    task.goal==='performance-metrics'&&Array.isArray(task.values)&&
    task.values.length<=4096&&task.values.every(n=>typeof n==='number'&&Number.isFinite(n)))&&
  (()=>{try{validateTaskGraph(x.tasks);validateTaskBindings(x.tasks);return true;}catch{return false;}})();
const stable=x=>JSON.stringify(x);
const hash=x=>digest(stable(x));
const requestPayload=batch=>({
  schema:1,key:batch.key,tasks:batch.tasks.map(task=>({
    goal:task.goal,values:task.values,dependsOn:task.dependsOn??[],
    ...(task.inputFrom?.length?{inputFrom:task.inputFrom}:{})
  }))
});
function snapshot(dir,key){
  const rows=readExperiments(dir);
  const registrations=rows.filter(row=>row.event.type==='batch-registered'&&
    row.event.key===key);
  if(registrations.length>1)throw Error('Duplicate batch registration');
  const registration=registrations[0];
  if(!registration)return null;
  const req=registration.event;
  if(req.schema!==1||!validBatch({key:req.key,tasks:req.tasks})||
     req.requestSha256!==hash({schema:1,key:req.key,tasks:req.tasks}))
    throw Error('Invalid durable batch registration');
  const states=req.tasks.map((task,index)=>({
    index,goal:task.goal,inputSha256:hash(task.values),
    inputFrom:task.inputFrom??[],reservationProvenance:null,
    status:'pending',dependsOn:task.dependsOn??[],reservationSeq:null,terminalSeq:null,
    decisionSeq:null,verificationSeq:null,result:null
  }));
  for(const row of rows){
    const event=row.event;
    if(event.batchKey!==key)continue;
    if(!['batch-item-started','batch-item-verified','batch-item-failed',
      'batch-item-quarantined','batch-item-blocked'].includes(event.type))
      continue;
    if(!Number.isInteger(event.index)||event.index<0||
       event.index>=states.length)throw Error('Invalid batch item index');
    const state=states[event.index];
    if(event.type==='batch-item-started'){
      if(state.status!=='pending'||event.inputSha256!==state.inputSha256||
         event.registrationSeq!==registration.seq)
        throw Error('Duplicate or invalid batch reservation');
      if(state.inputFrom.length){
        const reconstructed=resolveTaskInputs(req.tasks[event.index],event.index,states);
        if(event.resolvedInputSha256!==reconstructed.inputSha256||
           event.provenanceSha256!==reconstructed.provenanceSha256||
           event.bindings!==reconstructed.bindings)
          throw Error('Unverifiable input dataflow reservation');
        state.reservationProvenance=reconstructed;
      }
      state.status='in-flight';
      state.reservationSeq=row.seq;
    }else{
      if(event.type==='batch-item-blocked'){
        if(state.status!=='pending'||event.reservationSeq!==null||
           !Array.isArray(event.blockedBy)||
           !event.blockedBy.some(dep=>state.dependsOn.includes(dep)))
          throw Error('Invalid dependency block record');
        state.status='blocked';state.terminalSeq=row.seq;
        continue;
      }
      if(state.status!=='in-flight'||event.reservationSeq!==state.reservationSeq)
        throw Error('Orphan or duplicate batch completion');
      state.terminalSeq=row.seq;
      if(event.type==='batch-item-verified'){
        if(!Number.isSafeInteger(event.decisionSeq)||event.decisionSeq<1||
           !Number.isSafeInteger(event.verificationSeq)||
           event.verificationSeq<=event.decisionSeq||
           !/^[a-f0-9]{64}$/.test(event.outputSha256)||
           event.outputSha256!==hash(event.result))
          throw Error('Invalid batch verification record');
        state.status='verified';
        state.result=event.result;
        state.decisionSeq=event.decisionSeq;
        state.verificationSeq=event.verificationSeq;
      }else if(event.type==='batch-item-failed'){
        if(typeof event.reason!=='string'||event.reason.length>512)
          throw Error('Invalid batch failure record');
        state.status='failed';
      }else{
        if(event.reason!=='interrupted-with-uncertain-outcome')
          throw Error('Invalid batch quarantine');
        state.status='quarantined';
      }
    }
  }
  return {schema:1,key,registrationSeq:registration.seq,
    requestSha256:req.requestSha256,tasks:states,
    counts:Object.fromEntries(['pending','in-flight','verified','failed','quarantined','blocked']
      .map(status=>[status,states.filter(x=>x.status===status).length])),
    complete:states.every(x=>!['pending','in-flight'].includes(x.status))};
}
export function inspectTaskBatch(dir,key){
  if(!validKey(key))throw Error('Invalid batch idempotency key');
  return snapshot(dir,key);
}
export function planTaskBatch(dir,key,{maxItems=32}={}){
  const state=inspectTaskBatch(dir,key);
  if(!state)throw Error('Unknown batch');
  const graph=validateTaskGraph(state.tasks);
  const plan=scheduleTaskGraph(graph,state.tasks,{maxItems});
  const audit=auditTaskGraph(state);
  if(!audit.healthy)throw Error('Dependency chronology invalid');
  return {schema:1,key,graph:{nodes:graph.nodes,edges:graph.edges,
    topologicalOrder:graph.topologicalOrder},
    ready:plan.ready,blocked:plan.blocked,waiting:plan.waiting,
    remainingReady:plan.remainingReady,
    inFlight:state.tasks.filter(x=>x.status==='in-flight').map(x=>x.index),
    complete:state.complete,policy:plan.policy,
    dependencyAudit:audit,readOnly:true};
}
export function registerTaskBatch(dir,batch){
  if(!validBatch(batch))throw Error('Invalid bounded task batch');
  const request=requestPayload(batch),requestSha256=hash(request);
  return withExclusive(dir,()=>{
    const previous=snapshot(dir,batch.key);
    if(previous){
      const legacySha=hash({schema:1,key:batch.key,
        tasks:batch.tasks.map(({goal,values})=>({goal,values}))});
      const noDependencies=batch.tasks.every(t=>!(t.dependsOn?.length));
      if(previous.requestSha256!==requestSha256&&
         !(noDependencies&&previous.requestSha256===legacySha))
        throw Error('Idempotency key reused with different task payload');
      return {...previous,reused:true};
    }
    recordExperiment(dir,{type:'batch-registered',...request,requestSha256});
    return {...snapshot(dir,batch.key),reused:false};
  });
}
export function reconcileTaskBatch(dir,key,{dryRun=true}={}){
  if(!validKey(key)||typeof dryRun!=='boolean')
    throw Error('Invalid batch reconciliation request');
  const reconcile=()=>{
    const current=snapshot(dir,key);
    if(!current)throw Error('Unknown batch');
    const uncertain=current.tasks.filter(x=>x.status==='in-flight');
    if(!dryRun)for(const task of uncertain){
      recordExperiment(dir,{type:'batch-item-quarantined',batchKey:key,
        index:task.index,reservationSeq:task.reservationSeq,
        reason:'interrupted-with-uncertain-outcome'});
    }
    return {schema:1,key,mode:dryRun?'dry-run':'quarantine',
      uncertain:uncertain.map(x=>x.index),reexecuted:false,
      state:snapshot(dir,key)};
  };
  return dryRun?reconcile():withExclusive(dir,reconcile);
}
export function runTaskBatch(dir,key,{maxItems=32,executor=executeProofGuidedTask}={}){
  if(!validKey(key)||!Number.isSafeInteger(maxItems)||maxItems<1||
     maxItems>32||typeof executor!=='function')
    throw Error('Invalid bounded batch execution policy');
  const initial=snapshot(dir,key);
  if(!initial)throw Error('Unknown batch');
  if(initial.counts['in-flight'])
    throw Error('Uncertain in-flight work must be quarantined before resuming');
  let executed=0;
  // Phase 34: schedule only tasks with independently verified prerequisites.
  // A failed or quarantined dependency blocks its descendants permanently.
  // Re-evaluate after every completed item so newly ready children can run.
  for(const item of initial.tasks){
    if(executed>=maxItems)break;
    if(item.status!=='pending')continue;
    const graph=validateTaskGraph(initial.tasks);
    const status=snapshot(dir,key);
    const plan=scheduleTaskGraph(graph,status.tasks);
    if(plan.blocked.includes(item.index)){
      withExclusive(dir,()=>{
        const current=snapshot(dir,key);
        const dependencies=current.tasks[item.index].dependsOn;
        const blockedBy=dependencies.filter(dep=>
          ['failed','quarantined','blocked'].includes(current.tasks[dep].status));
        if(current.tasks[item.index].status==='pending'&&blockedBy.length)
          recordExperiment(dir,{type:'batch-item-blocked',batchKey:key,
            index:item.index,reservationSeq:null,blockedBy});
      });
      continue;
    }
    if(!plan.ready.includes(item.index))continue;
    const reservation=withExclusive(dir,()=>{
      const latest=snapshot(dir,key),state=latest.tasks[item.index];
      if(state.status!=='pending')return null;
      const graph=validateTaskGraph(latest.tasks);
      if(!scheduleTaskGraph(graph,latest.tasks).ready.includes(item.index))
        return null;
      const registration=readExperiments(dir).find(row=>row.seq===latest.registrationSeq);
      const declared=registration.event.tasks[item.index];
      const resolved=resolveTaskInputs(declared,item.index,latest.tasks);
      const row=recordExperiment(dir,{type:'batch-item-started',batchKey:key,
        index:item.index,registrationSeq:latest.registrationSeq,
        inputSha256:state.inputSha256,
        ...(declared.inputFrom?.length?{
          resolvedInputSha256:resolved.inputSha256,
          provenanceSha256:resolved.provenanceSha256,
          bindings:resolved.bindings}: {})});
      return {seq:row.seq,values:resolved.values,resolved};
    });
    if(!reservation)continue;
    executed++;
    const rows=readExperiments(dir);
    const registration=rows.find(row=>row.seq===initial.registrationSeq);
    const task=registration.event.tasks[item.index];
    let result;
    try{
      result=executor(dir,reservation.values,{goal:task.goal});
      if(!result||result.schema!==1||result.goal!==task.goal||
         typeof result.result!=='number'||!Number.isFinite(result.result)||
         !Number.isSafeInteger(result.decisionSeq)||
         !Number.isSafeInteger(result.verificationSeq))
        throw Error('Generated task returned invalid execution receipt');
      // Production executor has a separately validated Phase 30 proof receipt.
      // Check it before the batch item is marked verified.
      if(executor===executeProofGuidedTask){
        const audit=auditProofGuidedTask(dir,result.decisionSeq);
        if(!audit.historicalVerified||!audit.currentAuthorized||
           audit.verificationSeq!==result.verificationSeq)
          throw Error('Batch task proof receipt failed independent audit');
      }
      withExclusive(dir,()=>recordExperiment(dir,{
        type:'batch-item-verified',batchKey:key,index:item.index,
        reservationSeq:reservation.seq,decisionSeq:result.decisionSeq,
        verificationSeq:result.verificationSeq,
        result:result.result,outputSha256:hash(result.result),
        ...(task.inputFrom?.length?{resolvedInputSha256:reservation.resolved.inputSha256}: {})
      }));
    }catch(error){
      withExclusive(dir,()=>recordExperiment(dir,{
        type:'batch-item-failed',batchKey:key,index:item.index,
        reservationSeq:reservation.seq,
        reason:String(error?.message??error).slice(0,512)
      }));
    }
  }
  // Descendants of a task that failed during this run are blocked even
  // when maxItems was reached before their iteration.
  withExclusive(dir,()=>{
    let changed=true;
    while(changed){
      changed=false;
      const current=snapshot(dir,key);
      for(const task of current.tasks){
        if(task.status!=='pending')continue;
        const blockedBy=task.dependsOn.filter(dep=>
          ['failed','quarantined','blocked'].includes(current.tasks[dep].status));
        if(!blockedBy.length)continue;
        recordExperiment(dir,{type:'batch-item-blocked',batchKey:key,
          index:task.index,reservationSeq:null,blockedBy});
        changed=true;
      }
    }
  });
  const state=snapshot(dir,key);
  return {...state,executedThisRun:executed,
    automaticReplay:false};
}
export function auditTaskBatch(dir,key,{verifyReceipts=true}={}){
  const state=inspectTaskBatch(dir,key);
  if(!state)throw Error('Unknown batch');
  const graphAudit=auditTaskGraph(state);
  if(!graphAudit.healthy)throw Error('Batch dependency chronology failed independent audit');
  const ledger=verifyReceipts?auditExecutionLedger(dir,{maxDecisions:10000}):null;
  if(ledger&&!ledger.healthy)
    throw Error('Underlying proof execution ledger is not healthy');
  const verified=state.tasks.filter(x=>x.status==='verified');
  // Bind each derived input to exact parent outputs and prior durable receipts.
  // Rebuild the binding from persisted outputs instead of trusting the executor.
  const rows=readExperiments(dir);
  const registration=rows.find(row=>row.seq===state.registrationSeq);
  for(const task of state.tasks.filter(x=>x.inputFrom.length)){
    if(!task.reservationSeq)continue;
    const reservation=rows.find(row=>row.seq===task.reservationSeq)?.event;
    const declared=registration.event.tasks[task.index];
    auditTaskInputBinding(declared,task.index,state.tasks,reservation);
    if(task.status==='verified'){
      const completion=rows.find(row=>row.seq===task.terminalSeq)?.event;
      if(completion.resolvedInputSha256!==reservation.resolvedInputSha256)
        throw Error('Derived result is not bound to the reserved input digest');
    }
  }
  if(verifyReceipts)for(const task of verified){
    const audit=auditProofGuidedTask(dir,task.decisionSeq);
    if(!audit.historicalVerified||
       audit.verificationSeq!==task.verificationSeq||
       audit.receipt.outputSha256!==hash(task.result)||
       (task.inputFrom.length&&audit.receipt.inputSha256!==task.reservationProvenance.inputSha256))
      throw Error('Batch output cannot be traced to a verified proof execution');
  }
  return {...state,verifiedReceipts:verified.length,
    healthy:state.counts['in-flight']===0&&graphAudit.healthy&&(!ledger||ledger.healthy),
    dependencyAudit:graphAudit,
    integrity:'hash-chained-journal-and-proof-receipts'};
}
