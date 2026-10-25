import { readFileSync } from "node:fs";
import { searchDecisionOptimization } from "./intelligence-improvement-lab.mjs";
import { experimentRecord, writeExperimentRecord } from "./intelligence-experiment-evidence.mjs";
import { sourceDigest } from "./intelligence-self-revision.mjs";
const [output, sizeText, repetitionsText]=process.argv.slice(2);
if(!output){process.stderr.write("Usage: node host/intelligence-experiment-cli.mjs <new-evidence.json> [size] [repetitions]\n");process.exitCode=2;}
else try{
  const source=readFileSync(new URL("./intelligence-planner.mjs",import.meta.url),"utf8");
  const report=searchDecisionOptimization(source,{
    size:sizeText===undefined?256:Number(sizeText),
    repetitions:repetitionsText===undefined?50:Number(repetitionsText)});
  const record=experimentRecord({experimentId:"decision-tiebreak-v1",
    sourceSha256:sourceDigest(source),report});
  const saved=writeExperimentRecord(output,record);
  process.stdout.write(JSON.stringify({...saved,eligibleForReview:record.eligibleForReview,
    heldoutEquivalent:record.heldout.equivalent},null,2)+"\n");
}catch(error){process.stderr.write(error.message+"\n");process.exitCode=1;}
