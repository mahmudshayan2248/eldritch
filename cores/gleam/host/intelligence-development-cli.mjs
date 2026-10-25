import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { runDevelopment, recoverDevelopment, inspectDevelopment } from './intelligence-development.mjs';
import { chooseVerifiedDevelopmentObjective } from './intelligence-scheduler-runtime.mjs';
import { readExperiments } from './intelligence-development-memory.mjs';
import { ingestReference, knowledgeStats, learnedStrategies } from './intelligence-acquisition.mjs';
const [command, directory, ...args]=process.argv.slice(2);
if(!directory) throw Error('Usage: node host/intelligence-development-cli.mjs run|inspect|plan|resume|ingest|knowledge STORE [ARGS]');
const dir=resolve(directory); mkdirSync(dir,{recursive:true});
const abort=new AbortController();
process.on('SIGINT',()=>abort.abort()); process.on('SIGTERM',()=>abort.abort());
let result;
if(command==='run') result=runDevelopment(dir,{iterations:Number(args[0]??5),signal:abort.signal});
else if(command==='inspect') result=inspectDevelopment(dir);
else if(command==='plan') {
  const inspection=inspectDevelopment(dir);
  const chosen=chooseVerifiedDevelopmentObjective(dir,recoverDevelopment(dir),inspection,
    readExperiments(dir).map(x=>x.event));
  result={engine:chosen.engine,selected:chosen.selected?.id??null,
    objective:chosen.selected??null,evidence:chosen.evidence,
    outstandingObjectives:inspection.objectives.length};
}
else if(command==='resume') result=recoverDevelopment(dir);
else if(command==='ingest') result=ingestReference(dir,resolve(args[0]),args[1]);
else if(command==='knowledge') result={stats:knowledgeStats(dir),reasoning:learnedStrategies(dir)};
else throw Error('Unknown command');
console.log(JSON.stringify(result,null,2));
