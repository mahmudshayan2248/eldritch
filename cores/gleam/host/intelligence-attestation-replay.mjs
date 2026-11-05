// Phase 37: local durable challenge acceptance and replay prevention.
// Signature verification remains independent; accepting consumes a key+nonce once.
import {withExclusive} from './store.mjs';
import {readExperiments,recordExperiment,digest} from './intelligence-development-memory.mjs';
import {verifyLineageAttestation} from './intelligence-attestation.mjs';
const fail=reason=>{throw Error('Attestation acceptance: '+reason);};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const nonceOk=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const signatureHash=att=>digest(att.signature.value);
const pair=e=>e.keyId+':'+e.nonce;
export function auditAttestationAcceptances(dir,{maxRecords=2000}={}){
  if(!Number.isSafeInteger(maxRecords)||maxRecords<1||maxRecords>10000)
    fail('invalid audit budget');
  const accepted=readExperiments(dir).filter(r=>r.event.type==='attestation-accepted');
  if(accepted.length>maxRecords)fail('audit budget exceeded');
  const seen=new Set(),issues=[];
  for(const row of accepted){
    const e=row.event;
    if(!hex(e.keyId)||!hex(e.rootSha256)||!hex(e.policySha256)||
       !hex(e.signatureSha256)||!nonceOk(e.nonce)||
       !Number.isSafeInteger(e.issuedAtMs)||
       !Number.isSafeInteger(e.expiresAtMs)||
       e.expiresAtMs<=e.issuedAtMs)
      issues.push({seq:row.seq,code:'MALFORMED_ACCEPTANCE'});
    const p=pair(e);
    if(seen.has(p))issues.push({seq:row.seq,code:'REPLAYED_CHALLENGE'});
    seen.add(p);
  }
  return {schema:1,engine:'eldritch-attestation-replay-ledger',
    accepted:accepted.length,uniqueChallenges:seen.size,
    issues,healthy:issues.length===0,
    journalHead:readExperiments(dir).at(-1)?.hash??null};
}
export function acceptLineageAttestation(dir,bundle,policy,options={}){
  // Cryptographic verification occurs before AND inside the durable lock:
  // if the signature expires while waiting, acceptance must fail closed.
  verifyLineageAttestation(bundle,policy,options);
  return withExclusive(dir,()=>{
    const verification=verifyLineageAttestation(bundle,policy,options);
    const audit=auditAttestationAcceptances(dir);
    if(!audit.healthy)fail('existing replay ledger invalid');
    const rows=readExperiments(dir);
    const exists=rows.some(row=>row.event.type==='attestation-accepted'&&
      row.event.keyId===verification.keyId&&row.event.nonce===verification.nonce);
    if(exists)fail('challenge already consumed by this signer');
    const event={type:'attestation-accepted',schema:1,
      keyId:verification.keyId,nonce:verification.nonce,
      rootSha256:verification.rootSha256,
      signatureSha256:signatureHash(bundle),
      policySha256:verification.policySha256,
      repository:verification.repository,branch:verification.branch,
      audience:verification.audience,
      issuedAtMs:verification.issuedAtMs,expiresAtMs:verification.expiresAtMs};
    const recorded=recordExperiment(dir,event);
    return {schema:1,accepted:true,replayed:false,
      receiptSeq:recorded.seq,receiptHash:recorded.hash,
      keyId:verification.keyId,nonce:verification.nonce,
      rootSha256:verification.rootSha256,
      replayLedgerHealthy:true};
  });
}
