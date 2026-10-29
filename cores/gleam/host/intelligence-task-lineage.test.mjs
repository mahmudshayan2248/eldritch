import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from './intelligence-development-memory.mjs';
import {verifyTaskLineage} from './intelligence-task-lineage.mjs';
const h=x=>digest(JSON.stringify(x));
const raw=x=>digest(x);
function bundle(){
  const values=[[4,8],[5,12],[3,12],[7,17,15],[100]];
  const results=[12,17,15,39,100];
  const deps=[[],[0],[0],[1,2],[]];
  const refs=[[],[0],[0],[1,2],[]];
  const nodes=values.map((input,index)=>{
    const receipt={schema:1,verified:true,
      isolation:'docker-no-network-readonly',
      inputSha256:h(input),outputSha256:h(results[index]),
      sourceSha256:raw('source'),proofSha256:raw('proof'),
      manifestSha256:raw('manifest'),evidenceIndexes:[1,2,3,4,5]};
    return {index,dependsOn:deps[index],inputFrom:refs[index],
      literals:index===0?[4,8]:index===1?[5]:index===2?[3]:index===3?[7]:[100],
      resolvedInput:input,inputSha256:h(input),
      result:results[index],outputSha256:h(results[index]),
      reservationSeq:10+index*10,decisionSeq:11+index*10,
      verificationSeq:12+index*10,completionSeq:13+index*10,
      sourceSha256:receipt.sourceSha256,proofSha256:receipt.proofSha256,
      manifestSha256:receipt.manifestSha256,
      evidenceIndexes:receipt.evidenceIndexes,receipt};
  });
  const body={schema:1,engine:'eldritch-portable-dataflow-lineage',
    key:'phase36-batch',registrationSeq:1,requestSha256:raw('request'),
    journalHead:raw('journal'),nodes};
  return {...body,rootSha256:h(body)};
}
test('Phase 36 offline verifier validates multi-hop numeric provenance',()=>{
  const b=bundle();
  assert.deepEqual(verifyTaskLineage(b).outputs,[12,17,15,39,100]);
  assert.deepEqual(verifyTaskLineage(b),verifyTaskLineage(b));
});
test('Phase 36 rejects altered root digest',()=>{
  const b=bundle();b.nodes[3].result=40;
  assert.throws(()=>verifyTaskLineage(b),/root digest/);
});
test('Phase 36 rejects forged parent result even with recomputed bundle hash',()=>{
  const b=bundle();b.nodes[1].result=18;
  b.nodes[1].outputSha256=h(18);
  b.nodes[1].receipt.outputSha256=h(18);
  b.rootSha256=h((({rootSha256,...body})=>body)(b));
  assert.throws(()=>verifyTaskLineage(b),/numeric result mismatch/);
});
test('Phase 36 rejects forged dataflow even when root hash is recomputed',()=>{
  const b=bundle();b.nodes[3].resolvedInput=[7,17,16];
  b.nodes[3].inputSha256=h([7,17,16]);
  b.nodes[3].receipt.inputSha256=h([7,17,16]);
  b.rootSha256=h((({rootSha256,...body})=>body)(b));
  assert.throws(()=>verifyTaskLineage(b),/derived inputs differ/);
});
test('Phase 36 rejects execution chronology fraud',()=>{
  const b=bundle();b.nodes[3].reservationSeq=12;
  b.rootSha256=h((({rootSha256,...body})=>body)(b));
  assert.throws(()=>verifyTaskLineage(b),/chronology/);
});
test('Phase 36 rejects modified proof and source hashes',()=>{
  const b=bundle();b.nodes[2].receipt.sourceSha256=raw('other');
  b.rootSha256=h((({rootSha256,...body})=>body)(b));
  assert.throws(()=>verifyTaskLineage(b),/receipt mismatch/);
});
