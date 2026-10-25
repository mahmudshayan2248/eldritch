// Trusted adapter: execute an accepted, verified scheduler in the Docker
// experiment runtime and consume its output to select real development work.
// Generated JavaScript never executes directly in the coordinator process.
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest } from './intelligence-development-memory.mjs';
const base=fileURLToPath(new URL('.',import.meta.url));
const image='node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205';
const headName='generate-development-scheduler';
export function chooseVerifiedDevelopmentObjective(dir,heads,inspection,events) {
  const head=heads?.[headName];
  if(!head)return {selected:inspection.selected,engine:'builtin-utility-ranking',
    evidence:{acceptedScheduler:false}};
  if(typeof head.path!=='string'||
    !/^versions\/generate-development-scheduler-[a-f0-9]{16}\/candidate\.mjs$/.test(head.path)||
    !/^[a-f0-9]{64}$/.test(head.hash||''))
    throw Error('Untrusted verified scheduler head');
  const source=readFileSync(join(dir,head.path),'utf8');
  if(digest(source)!==head.hash)throw Error('Verified scheduler source digest mismatch');
  if(!Array.isArray(inspection.objectives)||!Array.isArray(events))throw Error('Invalid scheduler input');
  const objectives=inspection.objectives.map(o=>({
    id:o.id,benefit:o.benefit,cost:o.cost??1,risk:o.risk??0.1,
    contract:o.contract??null,requires:o.requires??[],
    resources:o.resources??{cpu:1,memoryMb:128},
  }));
  const stage=mkdtempSync(join(resolve(dir),'scheduler-dispatch-'));
  try{
    chmodSync(stage,0o755);
    const put=(filename,contents)=>{
      const destination=join(stage,filename);
      writeFileSync(destination,contents,{mode:0o644});
      chmodSync(destination,0o644);
    };
    put('candidate.mjs',source);
    put('input.json',JSON.stringify({objectives,events,
      options:{maxBatch:8,maxRisk:0.75,cpuBudget:8,memoryMb:1024}}));
    copyFileSync(join(base,'evolution-fixtures/scheduler-runner.mjs'),
      join(stage,'runner.mjs'));
    chmodSync(join(stage,'runner.mjs'),0o644);
    const args=['--host=unix:///var/run/docker.sock','run','--rm',
      '--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--pids-limit=32',
      '--memory=128m','--memory-swap=128m','--cpus=1',
      '--user=65534:65534','--mount',
      `type=bind,src=${stage},dst=/experiment,readonly`,
      '--workdir=/experiment',image,'node','runner.mjs'];
    const environment={...process.env};
    for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS',
      'DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete environment[key];
    const result=spawnSync('docker',args,{encoding:'utf8',timeout:20000,
      maxBuffer:256000,env:environment});
    if(result.status!==0)throw Error('Verified scheduler execution failed: '+
      (result.error?.message??result.stderr??'unknown').slice(0,600));
    const output=JSON.parse(result.stdout.trim());
    if(output.engine!=='eldritch-generated-development-scheduler'||
      output.schema!==1||!Array.isArray(output.queue)||
      output.queue.length>8||
      output.selected!==(output.queue[0]?.id??null)||
      output.queue.some(item=>!objectives.some(o=>o.id===item.id)))
      throw Error('Verified scheduler returned invalid decision');
    const selected=inspection.objectives.find(x=>x.id===output.selected)??null;
    if(inspection.objectives.length && !selected)
      throw Error('Verified scheduler failed to select available objective');
    return {selected,engine:'docker-verified-generated-scheduler',
      evidence:{acceptedScheduler:true,headSha256:head.hash,
        policy:output.policy,queue:output.queue.map(x=>({id:x.id,score:x.score})),
        skipped:output.skipped.length}};
  } finally {rmSync(stage,{recursive:true,force:true});}
}
