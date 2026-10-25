import test from "node:test";
import assert from "node:assert/strict";
import { verifyTieBreakCandidate } from "./intelligence-heldout-verifier.mjs";
test("held-out verification is deterministic and bounded",()=>{
  const a=verifyTieBreakCandidate({samples:100,seed:17});
  const b=verifyTieBreakCandidate({samples:100,seed:17});
  assert.deepEqual(a,b);
  assert.equal(a.exhaustivePairs,169);
  assert.equal(a.requiresHumanApproval,true);
});
test("lexical ordering is not silently accepted as locale ordering",()=>{
  const result=verifyTieBreakCandidate({samples:1});
  assert.equal(result.equivalent,false);
  assert.ok(result.failures.length>0);
});
test("invalid verification budgets are rejected",()=>{
  assert.throws(()=>verifyTieBreakCandidate({samples:0}));
  assert.throws(()=>verifyTieBreakCandidate({samples:20001}));
});
