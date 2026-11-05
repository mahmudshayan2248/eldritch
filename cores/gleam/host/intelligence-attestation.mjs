// Phase 37: Ed25519-signed portable lineage, explicitly pinned signer trust.
// This verifies the signer and numeric provenance, NOT machine identity or Docker attestation.
import {generateKeyPairSync,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {digest} from './intelligence-development-memory.mjs';
import {verifyTaskLineage} from './intelligence-task-lineage.mjs';

const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=reason=>{throw Error('Attestation verification: '+reason);};
const name=x=>typeof x==='string'&&x.length>0&&x.length<=128&&/^[A-Za-z0-9._:/-]+$/.test(x);
const nonceOk=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const hash=x=>digest(JSON.stringify(x));
const domain='ELDRITCH-EXECUTION-LINEAGE-V1';
const message=claim=>Buffer.from('ELDRITCH-ATTESTATION-V1\n'+JSON.stringify(claim),'utf8');
const publicKey=pem=>{
  const key=createPublicKey(pem);
  if(key.asymmetricKeyType!=='ed25519')fail('non-Ed25519 public key');
  return key;
};
export function attestationKeyId(pem){
  const key=publicKey(pem);
  return digest(key.export({type:'spki',format:'der'}));
}
export function generateAttestationKeypair(){
  const {privateKey,publicKey:pub}=generateKeyPairSync('ed25519');
  const privateKeyPem=privateKey.export({type:'pkcs8',format:'pem'}).toString();
  const publicKeyPem=pub.export({type:'spki',format:'pem'}).toString();
  return {privateKeyPem,publicKeyPem,keyId:attestationKeyId(publicKeyPem)};
}
export function createAttestationTrustPolicy(publicKeyPem,{
  repository,branch,audience='eldritch-experimental-audit',
  maxTtlSeconds=3600
}={}){
  if(!name(repository)||!name(branch)||!name(audience)||
     !Number.isInteger(maxTtlSeconds)||maxTtlSeconds<60||maxTtlSeconds>86400)
    fail('invalid trust policy scope');
  return {schema:1,repository,branch,audience,maxTtlSeconds,
    keys:[{keyId:attestationKeyId(publicKeyPem),publicKeyPem}],
    revokedKeyIds:[]};
}
export function signLineageAttestation(lineage,privateKeyPem,{
  repository,branch,audience='eldritch-experimental-audit',nonce,
  issuedAtMs=Date.now(),ttlSeconds=900
}={}){
  const evidence=verifyTaskLineage(lineage);
  if(!name(repository)||!name(branch)||!name(audience)||!nonceOk(nonce)||
     !Number.isSafeInteger(issuedAtMs)||issuedAtMs<0||
     !Number.isSafeInteger(ttlSeconds)||ttlSeconds<60||ttlSeconds>86400)
    fail('invalid attestation request');
  const privateKey=createPrivateKey(privateKeyPem);
  if(privateKey.asymmetricKeyType!=='ed25519')fail('non-Ed25519 private key');
  const pub=createPublicKey(privateKey).export({type:'spki',format:'pem'}).toString();
  const claim={schema:1,domain,signerKeyId:attestationKeyId(pub),
    repository,branch,audience,nonce,issuedAtMs,
    expiresAtMs:issuedAtMs+ttlSeconds*1000,
    lineageRootSha256:evidence.rootSha256,
    batchKey:evidence.batchKey,nodes:evidence.nodes,
    outputsSha256:hash(evidence.outputs)};
  const signature=sign(null,message(claim),privateKey).toString('base64');
  return {schema:1,engine:'eldritch-signed-execution-attestation',
    claim,signature:{algorithm:'Ed25519',value:signature},lineage};
}
export function verifyLineageAttestation(bundle,policy,{
  nowMs=Date.now(),expectedNonce=null
}={}){
  if(!bundle||bundle.schema!==1||
     bundle.engine!=='eldritch-signed-execution-attestation'||
     !bundle.claim||!bundle.signature||!bundle.lineage)
    fail('invalid signed bundle');
  const c=bundle.claim,s=bundle.signature;
  if(c.schema!==1||c.domain!==domain||!hex(c.signerKeyId)||
     !name(c.repository)||!name(c.branch)||!name(c.audience)||
     !nonceOk(c.nonce)||!hex(c.lineageRootSha256)||
     !name(c.batchKey)||!hex(c.outputsSha256)||
     !Number.isSafeInteger(c.nodes)||c.nodes<1||c.nodes>32||
     !Number.isSafeInteger(c.issuedAtMs)||c.issuedAtMs<0||
     !Number.isSafeInteger(c.expiresAtMs)||!Number.isSafeInteger(nowMs)||
     nowMs<0||c.expiresAtMs<=c.issuedAtMs)
    fail('malformed claim');
  if(expectedNonce!==null&&(!nonceOk(expectedNonce)||expectedNonce!==c.nonce))
    fail('challenge nonce mismatch');
  if(!policy||policy.schema!==1||!name(policy.repository)||
     !name(policy.branch)||!name(policy.audience)||
     !Number.isSafeInteger(policy.maxTtlSeconds)||
     policy.maxTtlSeconds<60||policy.maxTtlSeconds>86400||
     !Array.isArray(policy.keys)||policy.keys.length<1||policy.keys.length>16||
     !Array.isArray(policy.revokedKeyIds))
    fail('invalid explicitly pinned trust policy');
  if(c.repository!==policy.repository||c.branch!==policy.branch||
     c.audience!==policy.audience)
    fail('repository, branch or audience not trusted');
  if(c.issuedAtMs>nowMs+60000||c.expiresAtMs<=nowMs||
     c.expiresAtMs-c.issuedAtMs>policy.maxTtlSeconds*1000)
    fail('attestation expired, future-dated or excessive lifetime');
  if(policy.revokedKeyIds.includes(c.signerKeyId))
    fail('signer key revoked');
  const matches=policy.keys.filter(k=>k?.keyId===c.signerKeyId);
  if(matches.length!==1)fail('signer not uniquely pinned');
  const trusted=matches[0];
  if(attestationKeyId(trusted.publicKeyPem)!==c.signerKeyId)
    fail('trusted public key fingerprint mismatch');
  if(s.algorithm!=='Ed25519'||typeof s.value!=='string'||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(s.value))
    fail('invalid signature format');
  const raw=Buffer.from(s.value,'base64');
  if(raw.length!==64||raw.toString('base64')!==s.value||
     !verify(null,message(c),publicKey(trusted.publicKeyPem),raw))
    fail('Ed25519 signature invalid');
  const evidence=verifyTaskLineage(bundle.lineage);
  if(c.lineageRootSha256!==evidence.rootSha256||
     c.batchKey!==evidence.batchKey||c.nodes!==evidence.nodes||
     c.outputsSha256!==hash(evidence.outputs))
    fail('signed claim does not match independently verified lineage');
  return {schema:1,verified:true,signatureVerified:true,
    mode:'pinned-signer-and-offline-numeric-lineage',
    keyId:c.signerKeyId,repository:c.repository,branch:c.branch,
    audience:c.audience,nonce:c.nonce,issuedAtMs:c.issuedAtMs,
    expiresAtMs:c.expiresAtMs,rootSha256:c.lineageRootSha256,
    nodes:c.nodes,outputs:evidence.outputs,
    policySha256:hash(policy)};
}
