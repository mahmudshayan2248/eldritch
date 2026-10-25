// Deterministic iterative revision search over an operator-defined source objective.
import { rewriteSource } from "./intelligence-rewriter.mjs";
import { sourceDigest } from "./intelligence-self-revision.mjs";
export function evolveSource({path,source,objective,strategies,maxGenerations=8}) {
  if(!Array.isArray(strategies) || strategies.length<1 ||
    !Number.isSafeInteger(maxGenerations) || maxGenerations<1 ||
    maxGenerations>32) throw Error("Invalid evolution budget");
  let current=source;
  const history=[];
  for(const strategy of strategies.slice(0,maxGenerations)) {
    const next=rewriteSource({path,source:current,objective,
      edits:strategy.edits});
    history.push({generation:history.length+1,
      beforeSha256:next.beforeSha256,afterSha256:next.afterSha256,
      operations:next.trace});
    current=next.replacement;
  }
  return {schema:1,objective,path,initialSha256:sourceDigest(source),
    finalSha256:sourceDigest(current),generations:history.length,
    history,source:current,applied:false,requiresHumanApproval:true};
}
