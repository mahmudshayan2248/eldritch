// Phase 32: fail-closed recovery for interrupted proof-guided executions.
// Never replay a potentially completed side effect. Reconcile only the journal.
import { withExclusive } from './store.mjs';
import { readExperiments, recordExperiment } from './intelligence-development-memory.mjs';
import { auditExecutionLedger } from './intelligence-execution-ledger.mjs';

export function reconcileInterruptedProofExecutions(dir,{dryRun=true,maxRecoveries=100}={}){
  if(typeof dryRun!=='boolean'||!Number.isSafeInteger(maxRecoveries)||
     maxRecoveries<1||maxRecoveries>1000)
    throw Error('Invalid recovery policy');
  const inspect=()=>{
    const audit=auditExecutionLedger(dir,{maxDecisions:10000});
    const unexpected=audit.issues.filter(issue=>issue.code!=='INCOMPLETE_DECISION');
    if(unexpected.length)throw Error('Refusing recovery: journal has invalid, duplicate or orphan outcomes');
    const missing=audit.history.filter(row=>row.status==='incomplete')
      .map(row=>row.seq);
    if(missing.length>maxRecoveries)
      throw Error('Recovery budget exceeded');
    return {audit,missing};
  };
  if(dryRun){
    const {audit,missing}=inspect();
    return {schema:1,mode:'dry-run',recovered:0,
      incomplete:missing.length,decisionSequences:missing,
      safeToRecover:missing.length>0||audit.healthy,
      reexecuted:false};
  }
  return withExclusive(dir,()=>{
    const {missing}=inspect();
    const reconciled=[];
    for(const decisionSeq of missing){
      const rows=readExperiments(dir);
      const decision=rows.find(row=>row.seq===decisionSeq);
      if(decision?.event?.type!=='proof-decision')
        throw Error('Interrupted decision disappeared');
      if(rows.some(row=>row.event.decisionSeq===decisionSeq&&
        ['proof-execution-failed','proof-execution-verified'].includes(row.event.type)))
        throw Error('Terminal outcome appeared during reconciliation');
      const terminal=recordExperiment(dir,{
        type:'proof-execution-failed',decisionSeq,
        selected:decision.event.selected,
        reason:'interrupted-before-durable-verification',
        recovery:{schema:1,mode:'fail-closed',reexecuted:false}
      });
      reconciled.push({decisionSeq,terminalSeq:terminal.seq});
    }
    const after=auditExecutionLedger(dir,{maxDecisions:10000});
    if(!after.healthy||after.incomplete!==0)
      throw Error('Recovered journal failed independent audit');
    return {schema:1,mode:'fail-closed',recovered:reconciled.length,
      reconciled,reexecuted:false,ledgerHealthy:true,
      remainingIncomplete:after.incomplete};
  });
}
