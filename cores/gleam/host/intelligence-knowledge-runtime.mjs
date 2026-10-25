// Execute a verified, self-generated indexed knowledge engine on ELDRITCH's
// REAL persistent fact graph. Candidate code only runs in isolated Docker.
// The trusted coordinator independently validates returned facts and proof.
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest, readExperiments } from './intelligence-development-memory.mjs';
import { recoverDevelopment } from './intelligence-development.mjs';
import { knowledgeGraph } from './intelligence-acquisition.mjs';

const id='generate-knowledge-index';
const host=fileURLToPath(new URL('.',import.meta.url));
const image='node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205';
const fields=['subject','predicate','object','category','source'];

function validateResult(facts,request,result) {
  if(result?.schema!==1||result.query?.schema!==1||
     !Array.isArray(result.query.results)||result.query.results.length>256||
     result.statistics?.schema!==1||result.statistics.total!==facts.length)
    throw Error('Knowledge index returned invalid schema or fact count');
  const opts=request.query??{};
  const limit=opts.limit??25,offset=opts.offset??0;
  const expected=facts.map((fact,index)=>({index,...fact})).filter(fact=>
    fields.every(field=>opts[field]===undefined||opts[field]===fact[field])&&
    (fact.confidence??1)>=(opts.minConfidence??0));
  if(result.query.total!==expected.length ||
     result.query.offset!==offset||result.query.limit!==limit||
     JSON.stringify(result.query.results)!==JSON.stringify(expected.slice(offset,offset+limit)))
    throw Error('Generated index returned incorrect persistent fact retrieval');
  const distinct=(key)=>new Set(facts.map(f=>f[key])).size;
  if(result.statistics.distinctSubjects!==distinct('subject')||
     result.statistics.distinctPredicates!==distinct('predicate'))
    throw Error('Generated knowledge statistics mismatch');
  if(!request.path) {
    if(result.proof!==null)throw Error('Unrequested evidence proof');
    return;
  }
  const path=request.path,proof=result.proof;
  if(!proof||typeof proof.found!=='boolean'||!Array.isArray(proof.evidence))
    throw Error('Invalid returned evidence proof');
  const maxHops=path.maxHops??5,confidence=path.minConfidence??0;
  let current=path.from;
  for(const edge of proof.evidence) {
    if(!Number.isInteger(edge.index)||edge.index<0||edge.index>=facts.length||
       JSON.stringify(edge)!==JSON.stringify({index:edge.index,...facts[edge.index]})||
       edge.subject!==current||(edge.confidence??1)<confidence||
       (path.predicate!==undefined&&edge.predicate!==path.predicate))
      throw Error('Evidence does not correspond to a qualifying persistent fact');
    current=edge.object;
  }
  if(proof.hops!== (proof.found?proof.evidence.length:null) ||
     (proof.found && (current!==path.to || proof.hops>maxHops)) ||
     (!proof.found&&proof.evidence.length))
    throw Error('Invalid knowledge evidence chain');
  // Independent bounded shortest-path check to reject unsubstantiated proof
  // claims and false negatives. This runs on trusted data, not candidate code.
  let frontier=new Set([path.from]),visited=new Set([path.from]);
  let shortest=path.from===path.to?0:null;
  for(let hop=1;shortest===null&&hop<=maxHops;hop++){
    const next=new Set();
    for(const node of frontier)for(const fact of facts) {
      if(fact.subject!==node||(path.predicate!==undefined&&
         fact.predicate!==path.predicate)||(fact.confidence??1)<confidence)continue;
      if(fact.object===path.to){shortest=hop;break;}
      if(!visited.has(fact.object))next.add(fact.object);
    }
    for(const node of next)visited.add(node);
    frontier=next;
    if(!frontier.size)break;
  }
  if(proof.hops!==shortest)
    throw Error('Generated knowledge proof failed independent shortest-path check');
}

export function queryVerifiedKnowledge(dir,request={}) {
  if(!request||typeof request!=='object'||Array.isArray(request)||
     Buffer.byteLength(JSON.stringify(request))>65536)
    throw Error('Invalid knowledge request');
  const store=resolve(dir),records=readExperiments(store),heads=recoverDevelopment(store);
  const head=heads[id];
  const accepted=records.map(r=>r.event).filter(e=>e.type==='accepted'&&
    e.objective?.id===id&&e.objective?.kind==='knowledge-index'&&
    e.afterHash===head?.hash&&e.check?.passed===true&&e.regressionPassed===true).at(-1);
  if(!head||!accepted||!/^versions\/generate-knowledge-index-[a-f0-9]{16}\/candidate\.mjs$/.test(head.path)||
     !/^[a-f0-9]{64}$/.test(head.hash))
    throw Error('No verified generated knowledge-index head is available');
  const source=readFileSync(join(store,head.path),'utf8');
  if(digest(source)!==head.hash)throw Error('Verified knowledge-index source mismatch');
  const facts=knowledgeGraph(store).facts;
  if(!Array.isArray(facts)||facts.length>16384)
    throw Error('Persistent knowledge graph exceeds verified input limit');
  const stage=mkdtempSync(join(store,'knowledge-query-'));
  try{
    chmodSync(stage,0o755);
    for(const [name,data] of [
      ['candidate.mjs',source],
      ['input.json',JSON.stringify({facts,request})]
    ]){
      writeFileSync(join(stage,name),data,{mode:0o644});
      chmodSync(join(stage,name),0o644);
    }
    copyFileSync(join(host,'evolution-fixtures/knowledge-index-runner.mjs'),
      join(stage,'runner.mjs'));
    chmodSync(join(stage,'runner.mjs'),0o644);
    const env={...process.env};
    for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS',
      'DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[key];
    const args=['--host=unix:///var/run/docker.sock','run','--rm',
      '--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--pids-limit=32',
      '--memory=192m','--memory-swap=192m','--cpus=1',
      '--user=65534:65534','--mount',
      `type=bind,src=${stage},dst=/experiment,readonly`,
      '--workdir=/experiment',image,'node','--max-old-space-size=96','runner.mjs'];
    const run=spawnSync('docker',args,{encoding:'utf8',timeout:20000,
      maxBuffer:1024*1024,env});
    if(run.status!==0)
      throw Error('Isolated generated knowledge query failed: '+
        (run.error?.message??run.stderr??'unknown').slice(0,500));
    const result=JSON.parse(run.stdout.trim());
    validateResult(facts,request,result);
    return {engine:'docker-verified-generated-knowledge-index',sourceSha256:head.hash,
      verifiedAgainstPersistentFacts:true,
      isolation:'docker-no-network-readonly',...result};
  } finally {rmSync(stage,{recursive:true,force:true});}
}

// Operational use case: retrieve a genuine generated capability and
// independently prove its relation to the verified software domain.
export function auditVerifiedKnowledge(dir) {
  const facts=knowledgeGraph(dir).facts;
  const selected=facts.find(f=>f.category==='eldritch'&&
    f.predicate==='implements'&&f.object==='number-array-transform'&&
    f.source==='verified-experiment');
  if(!selected)throw Error('No verified numeric capability available for evidence audit');
  const result=queryVerifiedKnowledge(dir,{
    query:{subject:selected.subject,limit:20,minConfidence:1},
    path:{from:selected.subject,to:'number-array-transform',
      predicate:'implements',maxHops:2,minConfidence:1},
  });
  if(!result.proof?.found||!result.query.results.some(f=>
     f.predicate==='implements'&&f.object==='number-array-transform'))
    throw Error('Actual generated knowledge index could not establish capability provenance');
  return {engine:result.engine,capability:selected.subject,
    matchedFacts:result.query.total,proofHops:result.proof.hops,
    citedFactIndexes:result.proof.evidence.map(e=>e.index),
    persistentFacts:result.statistics.total,
    verifiedAgainstPersistentFacts:result.verifiedAgainstPersistentFacts,
    sourceSha256:result.sourceSha256};
}
