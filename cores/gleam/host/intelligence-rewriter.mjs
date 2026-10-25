// Code-native self-rewriter: deterministic source transformations with version history.
// It never touches coordinator/interlocks or executes generated code.
import { sourceDigest, proposeRevision } from "./intelligence-self-revision.mjs";
const operations = Object.freeze({
  "add-comment": (source, marker) => source.startsWith(marker) ? source : marker+"\n"+source,
  "replace-exact": (source, from, to) => {
    if (!from || source.split(from).length !== 2) throw Error("Expected one matching region");
    return source.replace(from,to);
  },
  "append-export": (source, snippet) => {
    if (!/^export (?:function|const) [a-zA-Z][\w]*\b/.test(snippet))
      throw Error("Expected exported function or constant");
    return source+"\n"+snippet+"\n";
  },
});
export function rewriteSource({path,source,objective,edits}) {
  if(typeof source!=="string" || typeof objective!=="string" ||
    objective.length<8 || !Array.isArray(edits) || edits.length<1 ||
    edits.length>32) throw Error("Invalid rewrite objective");
  let candidate=source;
  const trace=[];
  for(const edit of edits) {
    if(!edit || !Object.hasOwn(operations,edit.operation))
      throw Error("Unknown rewrite operation");
    if(edit.operation==="replace-exact")
      candidate=operations[edit.operation](candidate,edit.from,edit.to);
    else candidate=operations[edit.operation](candidate,edit.text);
    trace.push({operation:edit.operation,afterSha256:sourceDigest(candidate)});
  }
  const proposal=proposeRevision({path,original:source,replacement:candidate,
    rationale:objective,expectedSha256:sourceDigest(source),maxChangedBytes:65536});
  return {...proposal,trace,revisionCount:edits.length};
}
