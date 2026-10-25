// Run a bounded local experiment against the actual checked-out planner.
import { readFileSync } from "node:fs";
import { searchDecisionOptimization } from "./intelligence-improvement-lab.mjs";
const source = readFileSync(new URL("./intelligence-planner.mjs", import.meta.url), "utf8");
const size = process.argv[2] === undefined ? 256 : Number(process.argv[2]);
const repetitions = process.argv[3] === undefined ? 50 : Number(process.argv[3]);
try {
  const result = searchDecisionOptimization(source, { size, repetitions });
  // Avoid dumping replacement source in terminal; include the digest for review.
  const { proposal, ...summary } = result;
  process.stdout.write(JSON.stringify({
    ...summary,
    proposedRevision: proposal ? {
      path: proposal.path, beforeSha256: proposal.beforeSha256,
      afterSha256: proposal.afterSha256,
      requiresHumanApproval: true,
    } : null,
  }, null, 2) + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
