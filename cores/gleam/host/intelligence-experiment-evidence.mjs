// A deterministic, reviewable experiment record without code application.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
const digest = x=>createHash("sha256").update(x).digest("hex");
export function experimentRecord({experimentId,sourceSha256,report}) {
  if(typeof experimentId!=="string" || !/^[a-z][a-z0-9-]{0,63}$/.test(experimentId) ||
    !/^[a-f0-9]{64}$/.test(sourceSha256) ||
    !report || report.schema!==1 || report.applied!==false ||
    !Array.isArray(report.results) || !report.heldout)
    throw Error("Invalid experiment evidence");
  const evidence={schema:1,experimentId,sourceSha256,
    candidateResults:report.results,heldout:report.heldout,
    proposedRevisionSha256:report.proposal?.afterSha256??null,
    eligibleForReview:Boolean(report.proposal),
    applied:false,requiresHumanApproval:true};
  return {...evidence,evidenceSha256:digest(JSON.stringify(evidence))};
}
export function writeExperimentRecord(path,record) {
  if(typeof path!=="string" || !path.endsWith(".json") ||
    !record || record.schema!==1 || record.applied!==false)
    throw Error("Invalid evidence output");
  // Explicit caller-supplied output path; exclusive create prevents overwrite.
  if(existsSync(path)) throw Error("Experiment evidence already exists");
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(record,null,2)+"\n",{flag:"wx",mode:0o600});
  return {path,evidenceSha256:record.evidenceSha256};
}
