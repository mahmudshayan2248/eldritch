// Select verified generations against an independent correctness oracle.
// Source stays in memory; no module execution, deployment, or source writes.
import { rewriteSource } from "./intelligence-rewriter.mjs";
import { sourceDigest } from "./intelligence-self-revision.mjs";
import { verifyDecisionSource } from "./intelligence-source-verifier.mjs";

export function selectVerifiedEvolution({
  path, source, objective, strategies, maxCandidates=16,
}) {
  if(typeof source!=="string" || !Array.isArray(strategies) ||
    strategies.length<1 || !Number.isSafeInteger(maxCandidates) ||
    maxCandidates<1 || maxCandidates>64)
    throw Error("Invalid candidate selection request");
  const candidates=[];
  for(const [index,strategy] of strategies.slice(0,maxCandidates).entries()) {
    try {
      const revision=rewriteSource({path,source,objective,edits:strategy.edits});
      const verification=verifyDecisionSource(source,revision.replacement);
      candidates.push({index,sha256:revision.afterSha256,
        verification,source:revision.replacement,
        eligible:verification.verified && verification.equivalent});
    } catch(error) {
      candidates.push({index,eligible:false,error:error.message});
    }
  }
  const winner=candidates.find(x=>x.eligible)??null;
  return {
    schema:1,mode:"verified-candidate-selection",baselineSha256:sourceDigest(source),
    checked:candidates.length,
    selected:winner?{index:winner.index,sha256:winner.sha256,source:winner.source}:null,
    candidates:candidates.map(({source:ignored,...rest})=>rest),
    applied:false,requiresHumanApproval:true,
  };
}
