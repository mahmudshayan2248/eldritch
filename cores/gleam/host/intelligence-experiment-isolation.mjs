// OS isolation is mandatory; Docker unavailable means reject, never fall back to host execution.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
export function isolatedCheck(stage, kind, { image = 'node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205', timeoutMs = 20000, memoryMb = 128, cpus = 1 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000 || !Number.isSafeInteger(memoryMb) || memoryMb < 64 || memoryMb > 512 || !Number.isFinite(cpus) || cpus <= 0 || cpus > 2 || !['ranking','refactor','unique','graph','inference','composed','scheduler','knowledge-index','backward-chain'].includes(kind)) throw Error('Invalid isolation budget');
  const name='eldritch-experiment-'+randomUUID();
  const dockerEnv = { ...process.env };
  for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH']) delete dockerEnv[key];
  const docker = args => spawnSync('docker',['--host=unix:///var/run/docker.sock',...args],{encoding:'utf8',timeout:timeoutMs,maxBuffer:256000,env:dockerEnv});
  try {
    const result=docker(['run','--rm','--name',name,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=32',`--memory=${memoryMb}m`,`--memory-swap=${memoryMb}m`,`--cpus=${cpus}`,'--user=65534:65534','--ulimit','fsize=1024:1024','--mount',`type=bind,src=${resolve(stage)},dst=/experiment,readonly`,'--workdir=/experiment',image,'node','--max-old-space-size=64','--check','candidate.mjs']);
    if (result.status !== 0) return {passed:false,phase:'syntax',error:result.error?.message,stdout:result.stdout,stderr:result.stderr};
    const behavior=docker(['run','--rm','--name',name,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=32',`--memory=${memoryMb}m`,`--memory-swap=${memoryMb}m`,`--cpus=${cpus}`,'--user=65534:65534','--mount',`type=bind,src=${resolve(stage)},dst=/experiment,readonly`,'--workdir=/experiment',image,'node','--max-old-space-size=64','oracle.mjs',kind,'/experiment/candidate.mjs']);
    if(behavior.status !== 0) return {passed:false,phase:'behavior',exitCode:behavior.status,error:behavior.error?.message,stdout:behavior.stdout,stderr:behavior.stderr};
    const regression=docker(['run','--rm','--name',name,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=32',`--memory=${memoryMb}m`,`--memory-swap=${memoryMb}m`,`--cpus=${cpus}`,'--user=65534:65534','--mount',`type=bind,src=${resolve(stage)},dst=/experiment,readonly`,'--workdir=/experiment',image,'node','--max-old-space-size=64','--test','intelligence-core.test.mjs']);
    if(regression.status!==0) return {passed:false,phase:'candidate-regression',stdout:regression.stdout,stderr:regression.stderr};
    return {regression:regression.stdout,...JSON.parse(behavior.stdout.trim().split('\n').at(-1)),syntax:true,isolation:'docker-no-network-readonly'};
  } catch(error) { return {passed:false,phase:'isolation',error:error.message}; }
  finally { docker(['rm','-f',name]); }
}
