import test from "node:test";
import assert from "node:assert/strict";
import { rewriteSource } from "./intelligence-rewriter.mjs";
import { evolveSource } from "./intelligence-evolution.mjs";
const path="cores/gleam/host/intelligence-planner.mjs";
test("self-rewriter composes edits and records hashes",()=>{
  const result=rewriteSource({path,source:"export const value = 1;",
    objective:"Improve the module with a deterministic rewrite",
    edits:[{operation:"replace-exact",from:"value = 1",to:"value = 2"},
      {operation:"append-export",text:"export const extra = 3;"}]});
  assert.match(result.replacement,/value = 2/);
  assert.equal(result.trace.length,2);
  assert.equal(result.applied,false);
});
test("evolution creates a reproducible multi-generation lineage",()=>{
  const args={path,source:"export const value = 1;",
    objective:"Improve source through controlled generations",
    strategies:[{edits:[{operation:"replace-exact",from:"value = 1",to:"value = 2"}]},
      {edits:[{operation:"replace-exact",from:"value = 2",to:"value = 3"}]}]};
  const result=evolveSource(args);
  assert.equal(result.generations,2);
  assert.match(result.source,/value = 3/);
  assert.equal(result.history[0].afterSha256,result.history[1].beforeSha256);
  assert.deepEqual(evolveSource(args),result);
});
test("rejects unknown rewrite operations",()=>{
  assert.throws(()=>rewriteSource({path,source:"abc",
    objective:"Reject arbitrary transformations",
    edits:[{operation:"execute",text:"abc"}]}));
});
