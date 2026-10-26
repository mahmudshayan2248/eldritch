// Phase 31: independent, read-only integrity monitor for proof-guided actions.
// A journal event is not an authorization: each execution must have exactly
// one terminal outcome, correct ordering, and a verifiable receipt.
import { readExperiments, digest } from './intelligence-development-memory.mjs';
import { recoverDevelopment } from './intelligence-development.mjs';
import { listVerifiedCapabilities } from './intelligence-capability-runtime.mjs';

const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const failure=(code,seq,details)=>({code,seq,details});
export function auditExecutionLedger(dir,{maxDecisions=2000}={}){
  if(!Number.isSafeInteger(maxDecisions)||maxDecisions<1||maxDecisions>10000)
    throw Error('Invalid ledger audit budget');
  const rows=readExperiments(dir);
  const decisions=new Map(),terminals=new Map(),issues=[];
  for(const row of rows){
    const e=row.event;
    if(e.type==='proof-decision'){
      if(decisions.size>=maxDecisions)throw Error('Ledger audit budget exceeded');
      decisions.set(row.seq,e);
    }
    if(e.type==='proof-execution-verified'||e.type==='proof-execution-failed'){
      const id=e.decisionSeq;
      if(!Number.isSafeInteger(id)||id>=row.seq||id<1||
         !decisions.has(id)){
        issues.push(failure('ORPHAN_TERMINAL',row.seq,'No earlier decision'));
        continue;
      }
      if(terminals.has(id)){
        issues.push(failure('DUPLICATE_TERMINAL',row.seq,'Repeated outcome'));
        continue;
      }
      terminals.set(id,{seq:row.seq,event:e});
    }
  }
  const current=listVerifiedCapabilities(dir,'number-array');
  const heads=recoverDevelopment(dir);
  const history=[];
  for(const [seq,decision] of decisions){
    const terminal=terminals.get(seq);
    if(!terminal){
      issues.push(failure('INCOMPLETE_DECISION',seq,'No terminal outcome'));
      history.push({seq,status:'incomplete'});
      continue;
    }
    if(terminal.event.type==='proof-execution-failed'){
      history.push({seq,status:'failed',reason:terminal.event.reason??'unknown'});
      continue;
    }
    const r=terminal.event.receipt,plan=decision.plan;
    if(!plan||!r||plan.schema!==1||plan.proofRequired!==true||
       !plan.selectedProof?.proved||plan.selected!==decision.selected||
       plan.manifestSha256!==digest(JSON.stringify((({manifestSha256,...x})=>x)(plan)))||
       !sha(r.sourceSha256)||!sha(r.proofSha256)||!sha(r.outputSha256)||
       !sha(r.inputSha256)||!sha(r.manifestSha256)||
       r.verified!==true||r.isolation!=='docker-no-network-readonly'||
       r.goal!==decision.goal||r.selected!==decision.selected||
       r.sourceSha256!==decision.sourceSha256||
       r.sourceSha256!==plan.selectedProof.sourceSha256||
       r.proofSha256!==plan.selectedProof.proofSourceSha256||
       r.inputSha256!==decision.inputSha256||
       r.manifestSha256!==plan.manifestSha256||
       JSON.stringify(r.evidenceIndexes)!==JSON.stringify(plan.selectedProof.evidenceIndexes)||
       !Array.isArray(r.evidenceIndexes)||r.evidenceIndexes.length<5){
      issues.push(failure('INVALID_RECEIPT',seq,'Receipt does not match proven decision'));
      history.push({seq,status:'invalid'});
      continue;
    }
    const candidate=current.find(x=>x.id===decision.selected);
    const authorized=Boolean(candidate&&candidate.sha256===r.sourceSha256&&
      heads['generate-backward-chainer']?.hash===r.proofSha256);
    history.push({seq,status:authorized?'verified-current':'verified-historical',
      resultHash:r.outputSha256,verifiedAt:terminal.seq,
      sourceSha256:r.sourceSha256,authorized});
  }
  const verified=history.filter(x=>x.status==='verified-current').length;
  const historical=history.filter(x=>x.status==='verified-historical').length;
  const failed=history.filter(x=>x.status==='failed').length;
  return {schema:1,engine:'eldritch-independent-execution-ledger-audit',
    decisions:decisions.size,verified,historical,failed,
    incomplete:history.filter(x=>x.status==='incomplete').length,
    invalid:issues.length,healthy:issues.length===0,
    issues,history};
}
