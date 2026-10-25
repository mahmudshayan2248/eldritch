import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchDecisionOptimization } from "./intelligence-improvement-lab.mjs";
const source = readFileSync(new URL("./intelligence-planner.mjs", import.meta.url),"utf8");
test("lab evaluates candidates without modifying source", () => {
  const result = searchDecisionOptimization(source,{size:32,repetitions:3});
  assert.equal(result.applied,false);
  assert.equal(result.results.length,2);
  assert.ok(result.results.every(x=>x.correct));
  if (result.proposal) {
    assert.equal(result.proposal.requiresHumanApproval,true);
    assert.equal(result.proposal.applied,false);
  }
  assert.equal(readFileSync(new URL("./intelligence-planner.mjs",import.meta.url),"utf8"),source);
});
test("lab rejects unrecognized source and excessive workloads", () => {
  assert.throws(()=>searchDecisionOptimization("untrusted code"));
  assert.throws(()=>searchDecisionOptimization(source,{size:100000}));
});
