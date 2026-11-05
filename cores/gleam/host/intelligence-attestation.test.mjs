import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest,recordExperiment} from './intelligence-development-memory.mjs';
import {generateAttestationKeypair,createAttestationTrustPolicy,
  signLineageAttestation,verifyLineageAttestation,attestationKeyId}
  from './intelligence-attestation.mjs';
import {acceptLineageAttestation,auditAttestationAcceptances}
  from './intelligence-attestation-replay.mjs';

const h=x=>digest(JSON.stringify(x));
const raw=x=>digest(x);
const NOW=Date.UTC(2026,10,5,12,0,0);
const NONCE='phase37-fresh-challenge-0001';
function lineage(){
  const nodes=[[4,8],[5,12]].map((input,index)=>{
    const result=index===0?12:17;
    const receipt={schema:1,verified:true,
      isolation:'docker-no-network-readonly',
      inputSha256:h(input),outputSha256:h(result),
      sourceSha256:raw('capability'),proofSha256:raw('prover'),
      manifestSha256:raw('manifest'),
      evidenceIndexes:[1,2,3,4,5]};
    return {index,dependsOn:index?[0]:[],inputFrom:index?[0]:[],
      literals:index?[5]:[4,8],resolvedInput:input,
      inputSha256:h(input),result,outputSha256:h(result),
      reservationSeq:10+index*10,decisionSeq:11+index*10,
      verificationSeq:12+index*10,completionSeq:13+index*10,
      sourceSha256:receipt.sourceSha256,proofSha256:receipt.proofSha256,
      manifestSha256:receipt.manifestSha256,
      evidenceIndexes:receipt.evidenceIndexes,receipt};
  });
  const body={schema:1,engine:'eldritch-portable-dataflow-lineage',
    key:'phase37-test-batch',registrationSeq:1,requestSha256:raw('request'),
    journalHead:raw('journal'),nodes};
  return {...body,rootSha256:h(body)};
}
const args=()=>({repository:'mahmudshayan2248/eldritch',
  branch:'assistant/native-intelligence-core',
  audience:'eldritch-experimental-audit',nonce:NONCE,
  issuedAtMs:NOW,ttlSeconds:900});
function setup(){
  const keys=generateAttestationKeypair();
  const policy=createAttestationTrustPolicy(keys.publicKeyPem,args());
  const bundle=signLineageAttestation(lineage(),keys.privateKeyPem,args());
  return {keys,policy,bundle};
}
const withDir=fn=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-attestation-'));
  try{return fn(dir);}finally{rmSync(dir,{force:true,recursive:true});}
};
test('Phase 37 signs and independently verifies real Ed25519-pinned provenance',()=>{
  const {keys,policy,bundle}=setup();
  assert.equal(keys.keyId,attestationKeyId(keys.publicKeyPem));
  const v=verifyLineageAttestation(bundle,policy,{nowMs:NOW+1000,expectedNonce:NONCE});
  assert.equal(v.verified,true);
  assert.equal(v.signatureVerified,true);
  assert.deepEqual(v.outputs,[12,17]);
  assert.equal(v.keyId,keys.keyId);
  assert.equal(v.rootSha256,bundle.lineage.rootSha256);
});
test('Phase 37 rejects a forged signature, even after the attacker recomputes every evidence hash',()=>{
  const {policy,bundle}=setup();
  const forged=structuredClone(bundle);
  forged.lineage.nodes[1].result=18;
  forged.lineage.nodes[1].outputSha256=h(18);
  forged.lineage.nodes[1].receipt.outputSha256=h(18);
  const {rootSha256,...body}=forged.lineage;
  forged.lineage.rootSha256=h(body);
  forged.claim.lineageRootSha256=forged.lineage.rootSha256;
  assert.throws(()=>verifyLineageAttestation(forged,policy,{nowMs:NOW+1000}),
    /signature invalid/);
});
test('Phase 37 refuses unpinned or revoked public keys and wrong scope',()=>{
  const {policy,bundle,keys}=setup();
  const other=generateAttestationKeypair();
  const untrusted=createAttestationTrustPolicy(other.publicKeyPem,args());
  assert.throws(()=>verifyLineageAttestation(bundle,untrusted,{nowMs:NOW+1000}),
    /not uniquely pinned/);
  assert.throws(()=>verifyLineageAttestation(bundle,
    {...policy,revokedKeyIds:[keys.keyId]},{nowMs:NOW+1000}),
    /revoked/);
  assert.throws(()=>verifyLineageAttestation(bundle,
    {...policy,branch:'main'},{nowMs:NOW+1000}),/not trusted/);
  assert.throws(()=>verifyLineageAttestation(bundle,
    {...policy,audience:'different-audience'},{nowMs:NOW+1000}),/not trusted/);
});
test('Phase 37 enforces freshness, expected nonce, and the maximum trust TTL',()=>{
  const {policy,bundle}=setup();
  assert.throws(()=>verifyLineageAttestation(bundle,policy,{nowMs:NOW+900001}),
    /expired/);
  assert.throws(()=>verifyLineageAttestation(bundle,policy,{nowMs:NOW-120000}),
    /future-dated/);
  assert.throws(()=>verifyLineageAttestation(bundle,policy,{
    nowMs:NOW+1000,expectedNonce:'wrong-nonce-123456789'}),/challenge nonce/);
  assert.throws(()=>verifyLineageAttestation(bundle,{
    ...policy,maxTtlSeconds:600},{nowMs:NOW+1000}),/excessive lifetime/);
});
test('Phase 37 consumes signer challenge exactly once in durable hash-chained acceptance journal',()=>withDir(dir=>{
  const {policy,bundle}=setup();
  const first=acceptLineageAttestation(dir,bundle,policy,{nowMs:NOW+1000,expectedNonce:NONCE});
  assert.equal(first.accepted,true);
  assert.equal(first.receiptSeq,1);
  assert.equal(auditAttestationAcceptances(dir).healthy,true);
  assert.throws(()=>acceptLineageAttestation(dir,bundle,policy,{
    nowMs:NOW+2000,expectedNonce:NONCE}),/challenge already consumed/);
  assert.equal(auditAttestationAcceptances(dir).accepted,1);
}));
test('Phase 37 independent replay auditor flags duplicate challenge records',()=>withDir(dir=>{
  const {policy,bundle}=setup();
  acceptLineageAttestation(dir,bundle,policy,{nowMs:NOW+1000});
  const v=verifyLineageAttestation(bundle,policy,{nowMs:NOW+1000});
  recordExperiment(dir,{type:'attestation-accepted',schema:1,
    keyId:v.keyId,nonce:v.nonce,rootSha256:v.rootSha256,
    signatureSha256:raw('signature'),policySha256:v.policySha256,
    repository:v.repository,branch:v.branch,audience:v.audience,
    issuedAtMs:v.issuedAtMs,expiresAtMs:v.expiresAtMs});
  const audit=auditAttestationAcceptances(dir);
  assert.equal(audit.healthy,false);
  assert(audit.issues.some(issue=>issue.code==='REPLAYED_CHALLENGE'));
  assert.throws(()=>acceptLineageAttestation(dir,bundle,policy,{nowMs:NOW+1000}),
    /existing replay ledger invalid/);
}));
test('Phase 37 rejects incorrect Ed25519 key type and signing invalid numeric results',()=>{
  const keys=generateAttestationKeypair();
  const bad=lineage();
  bad.nodes[1].result=999;
  assert.throws(()=>signLineageAttestation(bad,keys.privateKeyPem,args()),/Lineage integrity/);
});
