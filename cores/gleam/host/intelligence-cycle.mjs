// Read-only intelligence cycle. No task execution, model calls, or mutation.
import { readKnowledge } from "./intelligence-knowledge.mjs";
import { inferFacts } from "./intelligence-reasoner.mjs";
import { planObjective, chooseAction } from "./intelligence-planner.mjs";

export function evaluateIntelligence({ facts, rules, goal, steps, actions,
  maxRisk = 0.5, maxFacts = 2048, maxRounds = 12 }) {
  const start = performance.now();
  const reasoning = inferFacts(facts, rules, { maxFacts, maxRounds });
  const planning = planObjective(goal, steps);
  const decision = chooseAction(actions, { maxRisk });
  const gaps = [];
  if (reasoning.truncated) gaps.push("inference_budget_exhausted");
  if (!decision.selected) gaps.push("no_acceptable_action");
  const result = {
    schema: 1, mode: "advisory", executed: false,
    requiresAuthorization: true, knowledge: {
      inputFacts: facts.length, derivedFacts: reasoning.proofs.length,
      totalFacts: reasoning.facts.length, proofs: reasoning.proofs,
    }, plan: planning, decision, metacognition: {
      gaps, confidence: gaps.length ? "limited" : "rule_conditional",
      explanation: "Conclusions depend on supplied premises and rules, not verified truth",
    },
  };
  const elapsedMs = performance.now() - start;
  return { ...result, benchmark: { elapsedMs,
    factsPerMs: reasoning.facts.length / Math.max(0.001, elapsedMs) } };
}

export function evaluateStoredKnowledge(dir, input) {
  const knowledge = readKnowledge(dir);
  return { knowledgeRevision: knowledge.revision,
    ...evaluateIntelligence({ ...input, facts: knowledge.facts.map(
      ({ subject, predicate, object }) => ({ subject, predicate, object })) }) };
}
