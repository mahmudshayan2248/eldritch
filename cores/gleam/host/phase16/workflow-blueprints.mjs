// Owner-readable deterministic offline workflow blueprint constructors.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone, text,
} from "./primitives.mjs";
import {
  validateProgram, inspectOfflineProgram, runOfflineProgram,
} from "./offline-runtime.mjs";

export function blueprint(id, steps, description = "") {
  const key = identifier(id);
  const program = validateProgram({ schema: 1, steps });
  return {
    id: key,
    description: text(description, 1024),
    program,
    fingerprint: digest(program),
    effects: {
      readsPrivateFiles: false,
      writesFiles: false,
      networkRequests: false,
      launchesProcesses: false,
    },
  };
}
export function explainBlueprint(raw) {
  object(raw);
  const plan = validateProgram(raw.program);
  const overview = inspectOfflineProgram(plan);
  return {
    id: identifier(raw.id),
    description: text(raw.description ?? "", 1024),
    ...overview,
    codeExecution: false,
  };
}
export function executeBlueprint(raw, options = {}) {
  object(raw);
  const plan = validateProgram(raw.program);
  const expected = digest(plan);
  assert(raw.fingerprint === expected, "E_BLUEPRINT_STALE",
    "Blueprint changed since review");
  const result = runOfflineProgram(plan, options);
  return { id: raw.id, fingerprint: raw.fingerprint,
    result, changedExternalState: false };
}
export function textKeywordsBlueprint(name, document,
  options = {}) {
  return blueprint(name, [
    { id: "keywords", capability: "text.keywords",
      input: text(document), args: safeClone(options) },
  ], "Extract ranked keywords from a bounded text");
}
export function textSummaryBlueprint(name, document, count = 3) {
  return blueprint(name, [
    { id: "summary", capability: "text.summary",
      input: text(document), args: { count: integer(count, 1, 32) } },
  ], "Score existing sentences without model inference");
}
export function numericProfileBlueprint(name, samples) {
  return blueprint(name, [
    { id: "summary", capability: "stats.summary",
      input: safeClone(samples) },
  ], "Produce a finite-number statistical profile");
}
export function tableAggregateBlueprint(name, records, keys, metrics) {
  return blueprint(name, [
    { id: "aggregate", capability: "table.aggregate",
      input: safeClone(records), args: {
        keys: safeClone(keys), metrics: safeClone(metrics),
      } },
  ], "Group and aggregate bounded records");
}
export function policyDecisionBlueprint(name, subject, policy) {
  return blueprint(name, [
    { id: "decision", capability: "policy.decide",
      input: safeClone(subject), args: { policy: safeClone(policy) } },
  ], "Apply explicit deny-first offline policy");
}
export function graphReviewBlueprint(name, graph, from, to) {
  return blueprint(name, [
    { id: "path", capability: "knowledge.shortest-path",
      input: safeClone(graph), args: {
        from: identifier(from), to: identifier(to),
      } },
  ], "Inspect an existing provenance graph path");
}
export function readinessBlueprint(name, graph, now, budget = 100) {
  return blueprint(name, [
    { id: "plan", capability: "dag.plan",
      input: safeClone(graph), args: {
        now: integer(now, 0, Number.MAX_SAFE_INTEGER),
        budget: integer(budget, 0, 1_000_000_000),
      } },
  ], "Plan eligible tasks without reserving resources");
}
export function capacityBlueprint(name, ledger, requests) {
  return blueprint(name, [
    { id: "allocation", capability: "resource.admit",
      input: safeClone(ledger), args: {
        requests: safeClone(requests),
        policy: "all-or-nothing",
      } },
  ], "Estimate all-or-nothing resource admission");
}
export function timelineBlueprint(name, log) {
  return blueprint(name, [
    { id: "timeline", capability: "events.timeline",
      input: safeClone(log) },
  ], "Inspect validated local event history");
}
export function searchBlueprint(name, documents, query, limit = 10) {
  return blueprint(name, [
    { id: "index", capability: "search.build",
      input: safeClone(documents) },
    { id: "results", capability: "search.rank",
      from: "index", args: {
        query: text(query, 2048), limit: integer(limit, 1, 256),
      } },
  ], "Build local inverted index and rank matching documents");
}
export function reviewBlueprintChanges(before, after) {
  object(before);
  object(after);
  const a = validateProgram(before.program);
  const b = validateProgram(after.program);
  const changes = [];
  const first = new Map(a.steps.map(step => [step.id, step]));
  const second = new Map(b.steps.map(step => [step.id, step]));
  for (const [id, step] of second) {
    if (!first.has(id)) changes.push({ type: "added", id });
    else if (digest(first.get(id)) !== digest(step)) {
      changes.push({ type: "changed", id });
    }
  }
  for (const id of first.keys()) {
    if (!second.has(id)) changes.push({ type: "removed", id });
  }
  return {
    beforeHash: digest(a),
    afterHash: digest(b),
    changes,
    needsReview: changes.length > 0,
    automaticallyApproved: false,
  };
}
export function blueprintCatalog() {
  return [
    { name: "keywords", purpose: "Keyword extraction from text",
      output: "term frequencies" },
    { name: "summary", purpose: "Sentence score ranking",
      output: "extractive candidates" },
    { name: "numeric-profile", purpose: "Numeric distribution analysis",
      output: "finite summary" },
    { name: "table-aggregate", purpose: "Group structured records",
      output: "aggregate table" },
    { name: "policy-decision", purpose: "Evaluate explicit rules",
      output: "allow, deny or review" },
    { name: "graph-review", purpose: "Find graph relation path",
      output: "bounded path" },
    { name: "readiness", purpose: "Plan ready dependent tasks",
      output: "read-only DAG plan" },
    { name: "capacity", purpose: "Check resource admission",
      output: "hypothetical allocation" },
    { name: "timeline", purpose: "Inspect event history",
      output: "validated timeline" },
    { name: "search", purpose: "Rank local text documents",
      output: "explainable TF-IDF search results" },
  ];
}
export function validateBlueprintSet(raw) {
  const items = boundedArray(raw, 256);
  const seen = new Set();
  return items.map(item => {
    object(item);
    const id = identifier(item.id);
    assert(!seen.has(id), "E_BLUEPRINT_DUP",
      "Blueprint id already declared");
    seen.add(id);
    const plan = validateProgram(item.program);
    assert(item.fingerprint === digest(plan), "E_BLUEPRINT_STALE",
      "Blueprint content changed");
    return blueprint(id, plan.steps, item.description);
  });
}
