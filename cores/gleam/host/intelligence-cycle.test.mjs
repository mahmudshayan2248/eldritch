import test from "node:test";
import assert from "node:assert/strict";
import { evaluateIntelligence } from "./intelligence-cycle.mjs";

const steps = [{ id: "finish", requires: [], cost: 2 }];
test("integrated cycle produces advisory decisions and timing", () => {
  const result = evaluateIntelligence({
    facts: [], rules: [], goal: "finish", steps,
    actions: [{ id: "safe", benefit: 10, cost: 1, risk: 0.1 }],
  });
  assert.equal(result.executed, false);
  assert.equal(result.plan.totalCost, 2);
  assert.equal(result.decision.selected, "safe");
  assert.ok(result.benchmark.elapsedMs >= 0);
});
test("risk gate blocks unsuitable actions", () => {
  const result = evaluateIntelligence({
    facts: [], rules: [], goal: "finish", steps,
    actions: [{ id: "risky", benefit: 10, cost: 1, risk: 0.9 }],
    maxRisk: 0.2,
  });
  assert.equal(result.decision.selected, null);
  assert.ok(result.metacognition.gaps.includes("no_acceptable_action"));
});
