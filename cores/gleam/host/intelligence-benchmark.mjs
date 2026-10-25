// Repeatable, seeded benchmark for code-native intelligence.
// Uses a fixed workload and does not perform network or file writes.
import { performance } from "node:perf_hooks";
import { evaluateIntelligence } from "./intelligence-cycle.mjs";

export function benchmarkIntelligence({ iterations = 100, nodes = 32 } = {}) {
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 10000 ||
      !Number.isSafeInteger(nodes) || nodes < 2 || nodes > 128)
    throw Error("Invalid benchmark bounds");
  const facts = Array.from({ length: nodes - 1 }, (_, i) => ({
    subject: "node" + i, predicate: "next", object: "node" + (i + 1),
  }));
  const rules = [{ id: "reverse", when: [
    { subject: "$x", predicate: "next", object: "$y" },
  ], then: { subject: "$y", predicate: "previous", object: "$x" } }];
  const steps = Array.from({ length: nodes }, (_, i) => ({
    id: "task" + i, requires: i ? ["task" + (i - 1)] : [], cost: 1,
  }));
  const actions = [
    { id: "conservative", benefit: 10, cost: 2, risk: 0.1 },
    { id: "aggressive", benefit: 18, cost: 1, risk: 0.8 },
  ];
  const timings = [];
  let derivedFacts = 0, selected = null;
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const result = evaluateIntelligence({
      facts, rules, goal: "task" + (nodes - 1), steps, actions,
      maxRisk: 0.5, maxRounds: 4,
    });
    timings.push(performance.now() - start);
    derivedFacts = result.knowledge.derivedFacts;
    selected = result.decision.selected;
  }
  timings.sort((a, b) => a - b);
  const percentile = p => timings[Math.min(timings.length - 1, Math.ceil(p * timings.length) - 1)];
  return { schema: 1, iterations, nodes, inputFacts: facts.length,
    derivedFacts, selected, executed: false, timingMs: {
      p50: percentile(0.5), p95: percentile(0.95), max: timings.at(-1),
    }, hardware: "measured_on_executing_host_only" };
}
