import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { digest, recordExperiment } from './intelligence-development-memory.mjs';
import { listVerifiedCapabilities, executeVerifiedCapability,
  analyzeDevelopmentWithGeneratedCode } from './intelligence-capability-runtime.mjs';
const host=fileURLToPath(new URL('.',import.meta.url));

test('ELDRITCH actually executes its accepted generated function on user input and its own real journal',()=>{
  const dir=mkdtempSync(join(tmpdir(),'eldritch-real-capability-'));
  try{
    chmodSync(dir,0o755);
    const contract={domain:'number-array',filter:'all',
      map:'identity',distinct:false,terminal:'sum'};
    const objective={id:'cap-1cbed6f46763811befd1',kind:'composed',
      problem:'Aggregate numeric development telemetry',contract};
    const source=synthesizeComposition(contract).source;
    const hash=digest(source),artifact='versions/'+objective.id+'-'+hash.slice(0,16);
    const location=join(dir,artifact);
    mkdirSync(location,{recursive:true,mode:0o755});
    chmodSync(location,0o755);
    writeFileSync(join(location,'candidate.mjs'),source,{mode:0o644});
    const event={type:'accepted',objective,artifact,
      beforeHash:digest(''),afterHash:hash,
      check:{passed:true,cases:142,medianMs:1.25},regressionPassed:true};
    recordExperiment(dir,event);
    assert.equal(listVerifiedCapabilities(dir,'number-array')[0].id,objective.id);
    const output=executeVerifiedCapability(dir,objective.id,[4,8,15,16,23,42]);
    assert.equal(output.result,108);
    assert.equal(output.executed,true);
    assert.equal(output.isolation,'docker-no-network-readonly');
    const telemetry=analyzeDevelopmentWithGeneratedCode(dir);
    assert.equal(telemetry.samples,1);
    assert.equal(telemetry.totalMedianMs,1.25);
    assert.equal(telemetry.verifiedAgainstIndependentSum,true);
    const input=join(dir,'real-values.json');
    writeFileSync(input,JSON.stringify([1,2,3,4]));
    const cli=spawnSync(process.execPath,[join(host,'intelligence-development-cli.mjs'),
      'apply',dir,objective.id,input],{encoding:'utf8',timeout:25000});
    assert.equal(cli.status,0,cli.stderr);
    assert.equal(JSON.parse(cli.stdout).result,10);
    assert.throws(()=>executeVerifiedCapability(dir,objective.id,['wrong-domain']),
      /domain/);
    writeFileSync(join(location,'candidate.mjs'),'export function transform() { return 999; }');
    assert.throws(()=>executeVerifiedCapability(dir,objective.id,[1,2]),/corrupted|hash mismatch/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
