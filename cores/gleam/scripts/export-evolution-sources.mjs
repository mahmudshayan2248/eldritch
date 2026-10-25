// Publish human-readable, independently accepted source code from ELDRITCH's
// experimental store. Never imports or executes the generated modules.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { readExperiments, digest } from '../host/intelligence-development-memory.mjs';
const [storeArg,destinationArg]=process.argv.slice(2);
if(!storeArg||!destinationArg)throw Error('Usage: export-evolution-sources.mjs STORE OUTPUT_DIR');
const store=resolve(storeArg), destination=resolve(destinationArg);
const records=readExperiments(store),latest=new Map();
for(const {event} of records){
  if(event.type==='accepted')latest.set(event.objective.id,event);
  if(event.type==='rollback'){
    if(event.previous) {
      const candidate=records.map(r=>r.event).filter(e=>
        e.type==='accepted'&&e.objective.id===event.id&&
        e.afterHash===event.previous.hash).at(-1);
      if(candidate)latest.set(event.id,candidate);
      else latest.delete(event.id);
    } else latest.delete(event.id);
  }
}
mkdirSync(destination,{recursive:true});
const entries=[];
for(const [id,event] of [...latest].sort((a,b)=>a[0].localeCompare(b[0],'en'))){
  if(!/^[a-z][a-z0-9_-]{0,79}$/.test(id)||
    !/^versions\/[a-z0-9-]+-[a-f0-9]{16}$/.test(event.artifact)||
    !/^[a-f0-9]{64}$/.test(event.afterHash))
    throw Error('Unsafe experiment artifact identifier');
  const root=join(store,event.artifact),filename=join(root,'candidate.mjs');
  const bytes=readFileSync(filename);
  if(bytes.length>262144||digest(bytes)!==event.afterHash)
    throw Error('Generated source failed integrity verification: '+id);
  const sourceFile=id+'.mjs';
  writeFileSync(join(destination,sourceFile),bytes);
  const diffFile=id+'.diff';
  const diff=readFileSync(join(root,'source.diff'));
  if(diff.length>1024*1024)throw Error('Diff exceeds publishing budget');
  writeFileSync(join(destination,diffFile),diff);
  entries.push({id,kind:event.objective.kind,
    domain:event.objective.contract?.domain??null,
    purpose:event.objective.problem,sha256:event.afterHash,
    cases:event.check?.cases??0,regressionPassed:event.regressionPassed,
    source:sourceFile,diff:diffFile});
}
writeFileSync(join(destination,'manifest.json'),JSON.stringify({
  schema:1,generatedBy:'ELDRITCH isolated self-evolution',
  accepted:entries.length,entries,
},null,2)+'\n');
const notable=entries.filter(x=>x.kind==='backward-chain'||x.kind==='knowledge-index'||x.kind==='scheduler'||x.kind==='graph'||
  x.kind==='inference'||x.kind==='ranking'||x.kind==='refactor');
const table=notable.map(x=>`| [${x.id}](./${x.source}) | ${x.purpose} | ${x.cases} | [Diff](./${x.diff}) |`).join('\n');
const description=[
  '# ELDRITCH — Real Generated Source Code',
  '',
  'These are **accepted experimental programs** written by the bounded ELDRITCH synthesis engine.',
  'Each file has a matching verified source hash, an independent behavioral check,',
  'and a separate regression-test result in the persistent experimental journal.',
  '',
  '**Published source modules:** '+entries.length,
  '',
  '## Larger / internal development programs',
  '',
  '| Module | Actual purpose | Behavior checks | Diff |',
  '|---|---|---:|---|',
  table||'| No system-level accepted modules yet | — | — | — |',
  '',
  '## Browse all generated functions',
  '',
  'See [manifest.json](./manifest.json) for every accepted module,',
  'its input domain, verification count, exact source digest and filename.',
  '',
  'This branch is an experimental source archive. Generated modules are not automatically deployed into production.',
  '',
].join('\n');
writeFileSync(join(destination,'README.md'),description);
console.log(JSON.stringify({exported:entries.length,notable:notable.length,
  largestFiles:entries.map(x=>({...x,bytes:statSync(join(destination,x.source)).size}))
    .sort((a,b)=>b.bytes-a.bytes).slice(0,5).map(x=>({id:x.id,bytes:x.bytes}))}));
