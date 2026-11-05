import { resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { runDevelopment, recoverDevelopment, inspectDevelopment } from './intelligence-development.mjs';
import { chooseVerifiedDevelopmentObjective } from './intelligence-scheduler-runtime.mjs';
import { listVerifiedCapabilities, executeVerifiedCapability,
  analyzeDevelopmentWithGeneratedCode } from './intelligence-capability-runtime.mjs';
import { readExperiments } from './intelligence-development-memory.mjs';
import { queryVerifiedKnowledge, auditVerifiedKnowledge } from './intelligence-knowledge-runtime.mjs';
import { proveVerifiedGoal, auditDevelopmentReasoning } from './intelligence-proof-runtime.mjs';
import { planVerifiedCapability } from './intelligence-proof-planner.mjs';
import { executeProofGuidedTask, auditProofGuidedTask } from './intelligence-proof-execution.mjs';
import { auditExecutionLedger } from './intelligence-execution-ledger.mjs';
import { reconcileInterruptedProofExecutions } from './intelligence-execution-recovery.mjs';
import { registerTaskBatch,inspectTaskBatch,planTaskBatch,reconcileTaskBatch,
  runTaskBatch,auditTaskBatch } from './intelligence-task-orchestrator.mjs';
import { ingestReference, knowledgeStats, learnedStrategies } from './intelligence-acquisition.mjs';
import { exportTaskLineage,verifyTaskLineage } from './intelligence-task-lineage.mjs';
import {generateAttestationKeypair,createAttestationTrustPolicy,
  signLineageAttestation,verifyLineageAttestation} from './intelligence-attestation.mjs';
import {acceptLineageAttestation,auditAttestationAcceptances} from './intelligence-attestation-replay.mjs';
const [command, directory, ...args]=process.argv.slice(2);
if(!directory) throw Error('Usage: node host/intelligence-development-cli.mjs run|inspect|plan|capabilities|apply|telemetry|query-knowledge|audit-knowledge|prove-goal|audit-reasoning|plan-capability|execute-proof-task|audit-proof-task|audit-execution-ledger|recover-proof-executions|batch-register|batch-inspect|batch-plan|batch-run|batch-reconcile|batch-audit|batch-export-lineage|verify-lineage|attestation-keygen|attestation-policy|attest-batch|verify-attestation|accept-attestation|audit-attestation-replay|resume|ingest|knowledge STORE [ARGS]');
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
else if(command==='capabilities') result=listVerifiedCapabilities(dir,args[0]??null);
else if(command==='apply') {
  if(!args[0]||!args[1])throw Error('Usage: apply STORE CAPABILITY_ID INPUT_JSON_FILE');
  result=executeVerifiedCapability(dir,args[0],JSON.parse(readFileSync(resolve(args[1]),'utf8')));
}
else if(command==='telemetry') result=analyzeDevelopmentWithGeneratedCode(dir);
else if(command==='audit-knowledge') result=auditVerifiedKnowledge(dir);
else if(command==='audit-reasoning') result=auditDevelopmentReasoning(dir);
else if(command==='plan-capability') result=planVerifiedCapability(dir,{goal:args[0]??'performance-metrics'});
else if(command==='execute-proof-task') {
  if(!args[0])throw Error('Usage: execute-proof-task STORE INPUT_JSON_FILE');
  result=executeProofGuidedTask(dir,JSON.parse(readFileSync(resolve(args[0]),'utf8')));
}
else if(command==='audit-proof-task') result=auditProofGuidedTask(dir,Number(args[0]));
else if(command==='audit-execution-ledger') result=auditExecutionLedger(dir);
else if(command==='recover-proof-executions') {
  if(args[0]!==undefined&&args[0]!=='--apply')
    throw Error('Usage: recover-proof-executions STORE [--apply]');
  result=reconcileInterruptedProofExecutions(dir,{dryRun:args[0]!=='--apply'});
}
else if(command==='batch-register') {
  if(!args[0])throw Error('Usage: batch-register STORE BATCH_JSON_FILE');
  result=registerTaskBatch(dir,JSON.parse(readFileSync(resolve(args[0]),'utf8')));
}
else if(command==='batch-inspect') result=inspectTaskBatch(dir,args[0]);
else if(command==='batch-plan') result=planTaskBatch(dir,args[0]);
else if(command==='batch-run') result=runTaskBatch(dir,args[0],{
  maxItems:args[1]===undefined?32:Number(args[1])
});
else if(command==='batch-reconcile') {
  if(args[1]!==undefined&&args[1]!=='--apply')
    throw Error('Usage: batch-reconcile STORE KEY [--apply]');
  result=reconcileTaskBatch(dir,args[0],{dryRun:args[1]!=='--apply'});
}
else if(command==='batch-audit') result=auditTaskBatch(dir,args[0]);
else if(command==='batch-export-lineage') result=exportTaskLineage(dir,args[0]);
else if(command==='verify-lineage') {
  if(!args[0])throw Error('Usage: verify-lineage STORE LINEAGE_JSON_FILE');
  result=verifyTaskLineage(JSON.parse(readFileSync(resolve(args[0]),'utf8')));
}
else if(command==='attestation-keygen') {
  if(!args[0])throw Error('Usage: attestation-keygen STORE OUTPUT_PREFIX');
  const keys=generateAttestationKeypair();
  const priv=resolve(args[0]+'.private.pem'),pub=resolve(args[0]+'.public.pem');
  writeFileSync(priv,keys.privateKeyPem,{flag:'wx',mode:0o600});
  try{
    writeFileSync(pub,keys.publicKeyPem,{flag:'wx',mode:0o644});
  }catch(error){
    unlinkSync(priv);
    throw error;
  }
  result={schema:1,keyId:keys.keyId,privateKeyPath:priv,publicKeyPath:pub,
    warning:'Never commit or share the private key. Pin the public key via an external trust policy.'};
}
else if(command==='attestation-policy') {
  if(!args[0]||!args[1]||!args[2])throw Error(
    'Usage: attestation-policy STORE PUBLIC_KEY_PEM REPOSITORY BRANCH [AUDIENCE]');
  result=createAttestationTrustPolicy(readFileSync(resolve(args[0]),'utf8'),{
    repository:args[1],branch:args[2],
    audience:args[3]??'eldritch-experimental-audit'
  });
}
else if(command==='attest-batch') {
  if(!args[0]||!args[1]||!args[2])throw Error(
    'Usage: attest-batch STORE BATCH_KEY PRIVATE_KEY_PEM SUBJECT_JSON');
  const subject=JSON.parse(readFileSync(resolve(args[2]),'utf8'));
  result=signLineageAttestation(exportTaskLineage(dir,args[0]),
    readFileSync(resolve(args[1]),'utf8'),subject);
}
else if(command==='verify-attestation') {
  if(!args[0]||!args[1])throw Error(
    'Usage: verify-attestation STORE SIGNED_JSON TRUST_POLICY_JSON [EXPECTED_NONCE]');
  result=verifyLineageAttestation(
    JSON.parse(readFileSync(resolve(args[0]),'utf8')),
    JSON.parse(readFileSync(resolve(args[1]),'utf8')),
    {expectedNonce:args[2]??null});
}
else if(command==='accept-attestation') {
  if(!args[0]||!args[1])throw Error(
    'Usage: accept-attestation STORE SIGNED_JSON TRUST_POLICY_JSON [EXPECTED_NONCE]');
  result=acceptLineageAttestation(dir,
    JSON.parse(readFileSync(resolve(args[0]),'utf8')),
    JSON.parse(readFileSync(resolve(args[1]),'utf8')),
    {expectedNonce:args[2]??null});
}
else if(command==='audit-attestation-replay') result=auditAttestationAcceptances(dir);
else if(command==='prove-goal') {
  if(!args[0])throw Error('Usage: prove-goal STORE JSON_REQUEST_FILE');
  result=proveVerifiedGoal(dir,JSON.parse(readFileSync(resolve(args[0]),'utf8')));
}
else if(command==='query-knowledge') {
  if(!args[0])throw Error('Usage: query-knowledge STORE JSON_REQUEST_FILE');
  result=queryVerifiedKnowledge(dir,JSON.parse(readFileSync(resolve(args[0]),'utf8')));
}
else throw Error('Unknown command');
console.log(JSON.stringify(result,null,2));
