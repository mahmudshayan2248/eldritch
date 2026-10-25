import test from "node:test";
import assert from "node:assert/strict";
import { inferFacts } from "./intelligence-reasoner.mjs";
import { planObjective, chooseAction } from "./intelligence-planner.mjs";
test("derives a transitive relationship and records proof", () => {
  const facts = [
    { subject: "a", predicate: "parent", object: "b" },
    { subject: "b", predicate: "parent", object: "c" },
  ];
  const rules = [{ id: "grandparent", when: [
    { subject: "$x", predicate: "parent", object: "$y" },
    { subject: "$y", predicate: "parent", object: "$z" },
  ], then: { subject: "$x", predicate: "grandparent", object: "$z" } }];
  const result = inferFacts(facts, rules);
  assert.equal(result.facts.some(f => f.subject === "a" &&
    f.predicate === "grandparent" && f.object === "c"), true);
  assert.equal(result.proofs[0].ruleId, "grandparent");
});
test("rejects malformed facts and limits inference growth", () => {
  assert.throws(() => inferFacts([{ subject: "A!", predicate: "p", object: "b" }], []));
  const result = inferFacts([{ subject: "a", predicate: "link", object: "b" }], [
    { id: "reverse", when: [{ subject: "$x", predicate: "link", object: "$y" }],
      then: { subject: "$y", predicate: "link", object: "$x" } },
  ], { maxFacts: 2 });
  assert.equal(result.facts.length, 2);
});
test("plans dependency order and total cost", () => {
  const plan = planObjective("deploy", [
    { id: "deploy", requires: ["test"], cost: 3 },
    { id: "build", requires: [], cost: 2 },
    { id: "test", requires: ["build"], cost: 1 },
  ]);
  assert.deepEqual(plan.order.map(s => s.id), ["build", "test", "deploy"]);
  assert.equal(plan.totalCost, 6);
  assert.equal(plan.executable, false);
});
test("rejects cyclic dependencies", () => {
  assert.throws(() => planObjective("a", [
    { id: "a", requires: ["b"], cost: 1 },
    { id: "b", requires: ["a"], cost: 1 },
  ]));
});
test("ranks risk-adjusted utility without executing actions", () => {
  const result = chooseAction([
    { id: "fast", benefit: 20, cost: 2, risk: 0.9 },
    { id: "safe", benefit: 10, cost: 1, risk: 0.1 },
  ]);
  assert.equal(result.selected, "safe");
  assert.equal(result.executed, false);
});
