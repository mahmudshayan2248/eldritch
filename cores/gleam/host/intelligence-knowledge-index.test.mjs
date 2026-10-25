import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync, rmSync,
  mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { synthesize, parseModule } from './intelligence-synthesis.mjs';
import { synthesizeKnowledgeIndex } from './intelligence-knowledge-synthesis.mjs';
import { readExperiments, digest, recordExperiment } from './intelligence-development-memory.mjs';
import { inspectDevelopment, recoverDevelopment } from './intelligence-development.mjs';
import { knowledgeGraph } from './intelligence-acquisition.mjs';
import { writeAtomicJSON } from './store.mjs';
import { auditVerifiedKnowledge, queryVerifiedKnowledge } from './intelligence-knowledge-runtime.mjs';

const host=fileURLToPath(new URL('.',import.meta.url));
const temporary=fn=>{
  const root=mkdtempSync(join(tmpdir(),'eldritch-knowledge-phase27-'));
  try{return fn(root);}finally{rmSync(root,{recursive:true,force:true});}
};

test('Phase 27 generates distinct substantial query engines using a bounded ESTree grammar',()=>{
  const sources=new Set();
  for(const strategy of ['indexed','scanning']){
    const result=synthesize({kind:'knowledge-index'},'',strategy);
    assert.equal(result.transformation.representation,'ESTree');
    assert(result.source.length>3500);
    parseModule(result.source);
    assert.deepEqual(result,synthesizeKnowledgeIndex({strategy}));
    assert.match(result.source,/function path\(/);
    assert.match(result.source,/function statistics\(/);
    assert.match(result.source,/function query\(/);
    sources.add(result.source);
  }
  assert.equal(sources.size,2);
  assert.throws(()=>synthesize({kind:'knowledge-index'},'already existing','indexed'));
  assert.throws(()=>synthesizeKnowledgeIndex({strategy:'injected'}),/strategy/);
});

test('Independent held-out oracle validates 350+ factual queries and proof paths',()=>temporary(root=>{
  const oracle=join(root,'oracle.mjs');
  copyFileSync(join(host,'evolution-fixtures/knowledge-index-oracle.mjs'),oracle);
  for(const strategy of ['indexed','scanning']){
    writeFileSync(join(root,'candidate.mjs'),synthesizeKnowledgeIndex({strategy}).source);
    const result=spawnSync(process.execPath,[oracle,'knowledge-index',
      join(root,'candidate.mjs')],{encoding:'utf8',timeout:20000});
    assert.equal(result.status,0,result.stderr);
    const report=JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.equal(report.passed,true);
    assert(report.cases>=350);
  }
  writeFileSync(join(root,'candidate.mjs'),
    'export function queryKnowledge(){return {schema:1}}; export function buildKnowledgeIndex(){return {query(){return {}}}};');
  const invalid=spawnSync(process.execPath,[oracle,'knowledge-index',
    join(root,'candidate.mjs')],{encoding:'utf8',timeout:20000});
  assert.notEqual(invalid.status,0,'Incorrect knowledge index must fail oracle');
}));

test('Inspector proposes a real missing knowledge-query capability without affecting earlier objectives',()=>temporary(root=>{
  const inspected=inspectDevelopment(root);
  const item=inspected.objectives.find(x=>x.id==='generate-knowledge-index');
  assert.equal(item.kind,'knowledge-index');
  assert.deepEqual(item.strategies,['indexed','scanning']);
  assert.equal(inspected.selected.id,'generate-unique');
}));

test('Recovered accepted knowledge index retrieves actual durable facts and cited proof in Docker',()=>temporary(root=>{
  chmodSync(root,0o755);
  const candidate=synthesizeKnowledgeIndex({strategy:'indexed'});
  const sha=digest(candidate.source),artifact='versions/generate-knowledge-index-'+sha.slice(0,16);
  const location=join(root,artifact);
  mkdirSync(location,{recursive:true,mode:0o755});chmodSync(location,0o755);
  writeFileSync(join(location,'candidate.mjs'),candidate.source,{mode:0o644});
  writeAtomicJSON(join(root,'development-knowledge.json'),{schema:1,sources:[],rejected:[],
    facts:[
      {subject:'cap-0001',predicate:'implements',object:'number-array-transform',
        category:'eldritch',source:'verified-experiment',confidence:1},
      {subject:'cap-0001',predicate:'maps',object:'identity',
        category:'eldritch',source:'verified-experiment',confidence:1},
      {subject:'cap-0002',predicate:'implements',object:'string-array-transform',
        category:'eldritch',source:'verified-experiment',confidence:1},
    ]});
  recordExperiment(root,{type:'accepted',objective:{id:'generate-knowledge-index',
    kind:'knowledge-index'},artifact,afterHash:sha,beforeHash:digest(''),
    check:{passed:true,cases:688},regressionPassed:true});
  assert.equal(recoverDevelopment(root)['generate-knowledge-index'].hash,sha);
  const result=queryVerifiedKnowledge(root,{
    query:{subject:'cap-0001',limit:10},
    path:{from:'cap-0001',to:'number-array-transform',predicate:'implements',maxHops:2},
  });
  assert.equal(result.query.total,2);
  assert.equal(result.proof.found,true);
  assert.equal(result.proof.hops,1);
  assert.deepEqual(result.proof.evidence.map(x=>x.index),[0]);
  assert.equal(result.statistics.total,3);
  assert.equal(result.verifiedAgainstPersistentFacts,true);
  const audit=auditVerifiedKnowledge(root);
  assert.equal(audit.capability,'cap-0001');
  assert.deepEqual(audit.citedFactIndexes,[0]);
  assert.equal(audit.proofHops,1);
  const request=join(root,'request.json');
  writeFileSync(request,JSON.stringify({query:{predicate:'implements',limit:20}}));
  const cli=spawnSync(process.execPath,[join(host,'intelligence-development-cli.mjs'),
    'query-knowledge',root,request],{encoding:'utf8',timeout:25000});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).query.total,2);
  const missing=queryVerifiedKnowledge(root,{
    query:{subject:'nonexistent'},
    path:{from:'cap-0002',to:'number-array-transform',maxHops:3}});
  assert.equal(missing.query.total,0);
  assert.equal(missing.proof.found,false);
  const journal=readExperiments(root);
  assert.equal(journal.length,1);
  assert.equal(knowledgeGraph(root).facts.length,3);
  writeFileSync(join(location,'candidate.mjs'),'export function queryKnowledge(){return {}; }');
  assert.throws(()=>queryVerifiedKnowledge(root,{}),/corrupted|mismatch/);
}));
