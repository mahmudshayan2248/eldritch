// Reproducible bounded demonstration; requires Docker and the documented image.
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDevelopment, recoverDevelopment } from '../host/intelligence-development.mjs';
import { ingestReference, learnedStrategies, knowledgeStats } from '../host/intelligence-acquisition.mjs';
import { readExperiments } from '../host/intelligence-development-memory.mjs';
import { isolatedCheck } from '../host/intelligence-experiment-isolation.mjs';
import { writeAtomicJSON } from '../host/store.mjs';
const dir=resolve(process.argv[2]??'/tmp/eldritch-self-evolution-demo');
mkdirSync(dir,{recursive:true});
const before=knowledgeStats(dir), unavailableBefore=learnedStrategies(dir).proofs.length===0;
ingestReference(dir,fileURLToPath(new URL('../host/evolution-fixtures',import.meta.url)),'reference.json');
const development=runDevelopment(dir,{iterations:8});
const heads=recoverDevelopment(dir), reload=[];
for(const [id,head] of Object.entries(heads)) {
  const artifact=join(dir,head.path,'..');
  const event=JSON.parse(readFileSync(join(artifact,'result.json'),'utf8'));
  reload.push({id,...isolatedCheck(artifact,event.objective.kind)});
}
const records=readExperiments(dir), accepted=records.filter(r=>r.event.type==='accepted'), rejected=records.filter(r=>r.event.type==='rejected');
const report={before,after:knowledgeStats(dir),unavailableBefore,proofs:learnedStrategies(dir).proofs,development,cycles:records.filter(r=>r.event.type==='objective').length,accepted:accepted.length,rejected:rejected.length,reload,passed:accepted.length>=5 && reload.every(x=>x.passed)};
writeAtomicJSON(join(dir,'summary.json'),report);
console.log(JSON.stringify(report,null,2));
if(!report.passed) process.exitCode=1;
