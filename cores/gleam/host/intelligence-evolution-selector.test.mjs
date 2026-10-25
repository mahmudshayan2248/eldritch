import test from "node:test";
import assert from "node:assert/strict";
import { verifyDecisionSource } from "./intelligence-source-verifier.mjs";
import { selectVerifiedEvolution } from "./intelligence-evolution-selector.mjs";
const path="cores/gleam/host/intelligence-planner.mjs";
const source='export const rank = (a,b) => a.id.localeCompare(b.id,"en");';
const lexical='(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)';
test("verifier rejects faster-looking but semantically different ordering",()=>{
  const result=verifyDecisionSource(source,source.replace('a.id.localeCompare(b.id,"en")',lexical));
  assert.equal(result.verified,true);
  assert.equal(result.equivalent,false);
  assert.ok(result.failures.length>0);
});
test("verifier rejects unrecognized generated source",()=>{
  const result=verifyDecisionSource(source,'export const rank = () => 0;');
  assert.equal(result.verified,false);
});
test("selector skips unsafe candidate and chooses equivalent revision",()=>{
  const result=selectVerifiedEvolution({
    path,source,objective:"Find a behavior preserving rewrite",
    strategies:[
      {edits:[{operation:"replace-exact",from:'a.id.localeCompare(b.id,"en")',to:lexical}]},
      {edits:[{operation:"replace-exact",from:"export const rank",to:"export const rank"}]},
      {edits:[{operation:"add-comment",text:"// Reviewed comparator source"}]},
    ],
  });
  assert.equal(result.candidates[0].eligible,false);
  assert.equal(result.selected?.index,2);
  assert.equal(result.applied,false);
});
