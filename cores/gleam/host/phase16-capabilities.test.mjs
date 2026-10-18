// Phase 16: deterministic capability invariants (offline, disposable, no I/O).
import test from "node:test";
import assert from "node:assert/strict";
import * as primitive from "./phase16/primitives.mjs";
import * as policy from "./phase16/policies.mjs";
import * as dag from "./phase16/task-graph.mjs";
import * as resource from "./phase16/resource-ledger.mjs";
import * as temporal from "./phase16/temporal.mjs";
import * as text from "./phase16/text-analysis.mjs";
import * as stat from "./phase16/statistics.mjs";
import * as table from "./phase16/tables.mjs";
import * as knowledge from "./phase16/knowledge-graph.mjs";
import * as search from "./phase16/search-index.mjs";

const T = 1_700_000_000_000;
const profile = { a: [1, 2], b: { c: "hello" } };
const graph = {
  tasks: [
    { id: "first", deps: [], priority: 1, estimate: 3, state: "done" },
    { id: "second", deps: ["first"], estimate: 2 },
    { id: "third", deps: ["second"], estimate: 4 },
  ],
};
const workerLedger = { capacity: { cpu: 8, memory: 32 }, reservations: [] };
const kg = { entities: [
  { id: "host", kind: "computer", labels: ["Host"] },
  { id: "worker", kind: "computer", labels: ["Worker"] },
  { id: "job", kind: "task", labels: ["Job"] },
], relations: [
  { id: "link-one", from: "host", to: "worker", kind: "coordinates",
    sources: ["mesh-ledger"] },
  { id: "link-two", from: "worker", to: "job", kind: "executes",
    sources: ["receipt"] },
] };

test("bounded JSON cloning prevents prototype pollution and aliasing", () => {
  const copy = primitive.safeClone(profile);
  copy.a.push(3);
  copy.b.c = "changed";
  assert.deepEqual(profile.a, [1, 2]);
  assert.equal(profile.b.c, "hello");
  assert.throws(() => primitive.safeClone({ x: undefined }), /JSON-compatible/);
  assert.throws(() => primitive.safeClone({ value: Infinity }), /finite/);
  assert.throws(() => primitive.safeClone({ value: NaN }), /finite/);
  assert.throws(() => primitive.safeClone({ value: BigInt(2) }), /JSON-compatible/);
  assert.throws(() => primitive.safeClone({ value: () => 2 }), /JSON-compatible/);
  assert.throws(() => primitive.safeClone({ value: Symbol("x") }), /JSON-compatible/);
  assert.throws(() => primitive.safeClone(new Date()), /plain object/);
  assert.throws(() => primitive.safeClone(new Set()), /plain object/);
  assert.throws(() => primitive.safeClone(new Map()), /plain object/);
  const cycle = {}; cycle.self = cycle;
  assert.throws(() => primitive.safeClone(cycle), /cyclic/);
  assert.throws(() => primitive.safeClone(new Array(3)), /Sparse/);
});

test("JSON Pointer access and immutability enforce object boundaries", () => {
  assert.deepEqual(primitive.getAt(profile, "/a"), [1, 2]);
  assert.equal(primitive.getAt(profile, "/b/c"), "hello");
  assert.equal(primitive.getAt(profile, "/nonexistent"), undefined);
  assert.equal(primitive.hasAt(profile, "/b/c"), true);
  assert.equal(primitive.hasAt(profile, "/b/d"), false);
  assert.equal(primitive.getAt(profile, ""), profile);
  const changed = primitive.setAt(profile, "/b/c", "updated");
  assert.equal(changed.b.c, "updated");
  assert.equal(profile.b.c, "hello");
  const removed = primitive.removeAt(profile, "/a/0");
  assert.deepEqual(removed.a, [2]);
  assert.deepEqual(profile.a, [1, 2]);
  assert.throws(() => primitive.removeAt(profile, ""), /root/);
  assert.throws(() => primitive.setAt(profile, "/bad/leaf", 5), /parent/);
  assert.throws(() => primitive.getAt(profile, "/__proto__/x"), /Reserved/);
  assert.throws(() => primitive.getAt(profile, "/a/~9"), /escaping/);
});

test("canonical digests are key-order invariant", () => {
  assert.equal(primitive.digest({ x: 1, y: 2 }),
    primitive.digest({ y: 2, x: 1 }));
  assert.equal(primitive.deepEqual({ b: 2, a: 1 },
    { a: 1, b: 2 }), true);
  assert.equal(primitive.deepEqual({ a: 1 }, { a: 2 }), false);
  assert.equal(primitive.compare(1, 2), -1);
  assert.equal(primitive.compare(2, 1), 1);
  assert.deepEqual(primitive.mergeObjects({ a: { x: 1 }, b: 2 },
    { a: { y: 2 } }), { a: { x: 1, y: 2 }, b: 2 });
});

test("policy deny overrides equal-priority allow and review", () => {
  const set = { defaultEffect: "deny", rules: [
    { id: "allow-limited", effect: "allow", priority: 10,
      when: { path: "/risk", op: "lte", value: 5 } },
    { id: "deny-expensive", effect: "deny", priority: 10,
      when: { path: "/expense", op: "gt", value: 100 } },
    { id: "manual-review", effect: "review", priority: 10,
      when: { path: "/review", op: "eq", value: true } },
  ] };
  assert.equal(policy.decide(set, { risk: 2 }).effect, "allow");
  assert.equal(policy.decide(set, { risk: 2, expense: 101 }).effect, "deny");
  assert.equal(policy.decide(set, { risk: 2, review: true }).effect, "review");
  assert.equal(policy.decide(set, { risk: 20 }).defaulted, true);
});

test("predicate trees use explicit logical operators", () => {
  const predicate = { all: [
    { path: "/enabled", op: "eq", value: true },
    { any: [
      { path: "/tags", op: "contains", value: "trusted" },
      { path: "/level", op: "between", value: [3, 7] },
    ] },
    { not: { path: "/blocked", op: "eq", value: true } },
  ] };
  assert.equal(policy.evaluatePredicate(predicate,
    { enabled: true, tags: ["trusted"], blocked: false }), true);
  assert.equal(policy.evaluatePredicate(predicate,
    { enabled: true, level: 5, blocked: true }), false);
  assert.equal(policy.evaluatePredicate({ path: "/missing", op: "exists" },
    { a: 1 }), false);
  assert.equal(policy.evaluatePredicate({ path: "/missing", op: "missing" },
    { a: 1 }), true);
  assert.equal(policy.evaluatePredicate({ path: "/word", op: "starts-with",
    value: "eld" }, { word: "eldritch" }), true);
  assert.throws(() => policy.validatePredicate({ path: "/x", op: "eval",
    value: 1 }), /Unsupported/);
});

test("DAG ordering, layering and critical path are reproducible", () => {
  assert.deepEqual(dag.topologicalOrder(dag.normalizeGraph(graph)),
    ["first", "second", "third"]);
  assert.deepEqual(dag.graphLevels(graph),
    [["first"], ["second"], ["third"]]);
  const summary = dag.graphSummary(graph);
  assert.equal(summary.count, 3);
  assert.equal(summary.totalEstimate, 9);
  assert.deepEqual(summary.roots, ["first"]);
  assert.deepEqual(summary.leaves, ["third"]);
  assert.deepEqual(dag.criticalPath(graph).path,
    ["first", "second", "third"]);
  assert.deepEqual(dag.graphImpact(graph, "first").affected,
    ["second", "third"]);
});

test("DAG validation rejects missing, cyclic, duplicate and self references", () => {
  assert.throws(() => dag.normalizeGraph({ tasks: [
    { id: "a", deps: ["a"] },
  ] }), /itself/);
  assert.throws(() => dag.normalizeGraph({ tasks: [
    { id: "a", deps: ["missing"] },
  ] }), /missing dependency/);
  assert.throws(() => dag.normalizeGraph({ tasks: [
    { id: "a" }, { id: "a" },
  ] }), /Duplicate task id/);
  assert.throws(() => dag.normalizeGraph({ tasks: [
    { id: "a", deps: ["b"] },
    { id: "b", deps: ["a"] },
  ] }), /Cyclic/);
});

test("budgeted DAG planning respects dependency state and priority", () => {
  const planned = dag.planReady(graph, { now: T, limit: 1, budget: 2 });
  assert.deepEqual(planned.selected, ["second"]);
  assert.equal(planned.spent, 2);
  const transitioned = dag.applyTaskTransition(graph, "second", "ready");
  assert.equal(transitioned.state, "ready");
  assert.equal(graph.tasks[1].state, undefined);
  assert.throws(() => dag.applyTaskTransition(graph, "second", "done"),
    /not permitted/);
  const cascade = dag.cancelCascade(graph, "second");
  assert.deepEqual(cascade.cancelled, ["second", "third"]);
});

test("resource planning rejects overcommit and reserves atomically", () => {
  const admitted = resource.reserve(workerLedger, {
    id: "task-a", demand: { cpu: 4, memory: 16 },
  });
  assert.equal(admitted.admitted, true);
  assert.equal(resource.resourceUsage(admitted.ledger).available.cpu, 4);
  const rejected = resource.reserve(admitted.ledger, {
    id: "task-b", demand: { cpu: 5 },
  });
  assert.equal(rejected.admitted, false);
  assert.equal(resource.release(admitted.ledger, "task-a").released, true);
  assert.equal(resource.canReserve(workerLedger, { cpu: 8 }).admitted, true);
  assert.equal(resource.canReserve(workerLedger, { cpu: 9 }).admitted, false);
  assert.throws(() => resource.canReserve(workerLedger, { gpu: 1 }),
    /unregistered/);
});

test("batch reservation policies distinguish partial from all-or-nothing", () => {
  const requests = [
    { id: "small", priority: 10, demand: { cpu: 3 } },
    { id: "large", priority: 0, demand: { cpu: 7 } },
  ];
  const partial = resource.batchAdmit(workerLedger, requests);
  assert.deepEqual(partial.accepted, ["small"]);
  assert.equal(partial.rejected.length, 1);
  const atomic = resource.batchAdmit(workerLedger, requests,
    { policy: "all-or-nothing" });
  assert.equal(atomic.committed, false);
  assert.deepEqual(atomic.accepted, []);
  assert.equal(resource.resourceUsage(atomic.ledger).used.cpu, 0);
});

test("UTC time windows preserve half-open interval semantics", () => {
  const a = { start: T, end: T + 3600_000 };
  const b = { start: T + 1800_000, end: T + 5400_000 };
  const c = { start: T + 3600_000, end: T + 7200_000 };
  assert.equal(temporal.containsTime(a, T), true);
  assert.equal(temporal.containsTime(a, T + 3600_000), false);
  assert.equal(temporal.overlapsInterval(a, b), true);
  assert.equal(temporal.overlapsInterval(a, c), false);
  assert.deepEqual(temporal.intersectInterval(a, b),
    { start: T + 1800_000, end: T + 3600_000 });
  assert.deepEqual(temporal.unionIntervals([a, b, c]),
    [{ start: T, end: T + 7200_000 }]);
  assert.deepEqual(temporal.subtractIntervals(a,
    [{ start: T + 1200_000, end: T + 2400_000 }]), [
      { start: T, end: T + 1200_000 },
      { start: T + 2400_000, end: T + 3600_000 },
    ]);
});

test("UTC recurrence and slot selection are bounded", () => {
  const rule = { frequency: "daily", interval: 1, count: 3, start: T };
  assert.deepEqual(temporal.expandRecurrence(rule),
    [T, T + 86400_000, T + 2 * 86400_000]);
  const slot = temporal.findAvailableSlot({
    horizon: { start: T, end: T + 120_000 },
    blocked: [{ start: T + 10_000, end: T + 50_000 }],
    lengthMs: 30_000, preference: "latest",
  });
  assert.equal(slot.available, true);
  assert.deepEqual(slot.window, {
    start: T + 90_000, end: T + 120_000,
  });
  assert.throws(() => temporal.utcTimestamp("2026-10-18"),
    /Only explicit UTC/);
});

test("text normalization, search and extractive scoring remain local", () => {
  assert.deepEqual(text.tokenizeText(" HELLO, world!  HELLO  "),
    ["hello", "world", "hello"]);
  assert.equal(text.jaccardSimilarity("red blue", "blue red"), 1);
  assert.equal(text.diceSimilarity("red blue", "red green"), 0.5);
  assert.equal(text.cosineSimilarity("cat dog", "cat dog"), 1);
  assert.equal(text.levenshteinDistance("kitten", "sitting"), 3);
  assert.deepEqual(text.ngrams("a b c", 2), ["a b", "b c"]);
  assert.equal(text.closestText("blue green", ["black", "green blue"])[0]
    .index, 1);
  assert.equal(text.textFingerprint("one two. three.").sentences, 2);
  assert.deepEqual(text.extractKeywords("alpha alpha beta", {
    minLength: 4, minCount: 2 }).map(row => row.term), ["alpha"]);
});

test("numeric statistics, regression, distribution and bootstrap are reproducible", () => {
  assert.equal(stat.total([1, 2, 3]), 6);
  assert.equal(stat.mean([1, 2, 3]), 2);
  assert.equal(stat.median([1, 2, 3, 4]), 2.5);
  assert.equal(stat.quantile([1, 2, 3], 0.5), 2);
  assert.equal(stat.variance([1, 2, 3]), 2 / 3);
  assert.equal(stat.deviation([9, 9, 9]), 0);
  assert.deepEqual(stat.mode([1, 2, 2, 3]), [2]);
  assert.equal(stat.pearson([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(stat.linearRegression([1, 2, 3],
    [2, 4, 6]).slope, 2);
  assert.deepEqual(stat.movingAverage([1, 2, 3, 4], 2),
    [1.5, 2.5, 3.5]);
  assert.deepEqual(stat.difference([1, 3, 6]), [2, 3]);
  assert.deepEqual(stat.cumulative([1, 3, 6]), [1, 4, 10]);
  assert.deepEqual(stat.rankValues([5, 2, 5]), [2.5, 1, 2.5]);
  assert.deepEqual(stat.bootstrapMeans([5], 10, 17),
    Array(10).fill(5));
  assert.deepEqual(stat.histogram([1, 2, 2, 3], [1, 2, 3]),
    { edges: [1, 2, 3], counts: [1, 3], below: 0, above: 0 });
});

test("tabular transforms support stable joins, groups and constraints", () => {
  const rows = [
    { id: "a", team: "red", score: 1 },
    { id: "b", team: "red", score: 3 },
    { id: "c", team: "blue", score: 4 },
  ];
  assert.deepEqual(table.fields(rows), ["id", "score", "team"]);
  assert.deepEqual(table.projectRows(rows, ["id"]),
    [{ id: "a" }, { id: "b" }, { id: "c" }]);
  assert.equal(table.filterRows(rows,
    { path: "/score", op: "gt", value: 2 }).length, 2);
  assert.equal(table.orderRows(rows,
    [{ field: "score", direction: "desc" }])[0].id, "c");
  assert.equal(table.groupRows(rows, ["team"]).length, 2);
  assert.deepEqual(table.aggregateRows(rows, ["team"],
    [{ field: "score", op: "sum", as: "total" }]), [
    { team: "blue", total: 4 },
    { team: "red", total: 4 },
  ]);
  assert.equal(table.joinRows(rows, [{ key: "a" }],
    { leftField: "id", rightField: "key" }).length, 1);
  assert.equal(table.validateUniqueKey(rows, ["id"]).unique, true);
  assert.equal(table.validateUniqueKey(rows, ["team"]).unique, false);
});

test("knowledge graph connectivity, evidence and shortest path are explicit", () => {
  const normalized = knowledge.normalizeKnowledge(kg);
  assert.equal(normalized.entities.length, 3);
  assert.equal(normalized.relations.length, 2);
  assert.deepEqual(knowledge.shortestPath(kg, "host", "job").nodes,
    ["host", "worker", "job"]);
  assert.deepEqual(knowledge.connectedComponents(kg),
    [["host", "job", "worker"]]);
  assert.equal(knowledge.graphDiagnostics(kg).provenanceGaps.length, 0);
  assert.equal(knowledge.confidencePath(kg,
    ["host", "worker", "job"]).confidence, 1);
  assert.equal(knowledge.relationEvidence(kg, "link-one")
    .hasProvenance, true);
  assert.deepEqual(knowledge.graphImpact, undefined);
});

test("inverted index ranks localized documents without external embedding", () => {
  const docs = [
    { id: "coordinator", title: "worker coordinator",
      body: "durable job lease heartbeat coordinator", tags: ["ops"] },
    { id: "worker", title: "worker",
      body: "lease completion receipt", tags: ["ops"] },
    { id: "other", title: "history",
      body: "history archive snapshot", tags: ["storage"] },
  ];
  const index = search.buildIndex(docs);
  assert.equal(index.totalDocuments, 3);
  assert.equal(search.documentFrequency(index, "lease"), 2);
  assert.equal(search.rankSearch(index, "heartbeat coordinator")[0].id,
    "coordinator");
  assert.deepEqual(search.booleanSearch(index, {
    all: ["lease"], none: ["heartbeat"],
  }), ["worker"]);
  assert.equal(search.searchByTag(index, ["ops"]).length, 2);
  assert.ok(search.suggestTerms(index, "lea").includes("lease"));
  assert.equal(search.relatedDocuments(index, "coordinator")[0].id, "worker");
  assert.equal(search.rebuildIndex(index, docs).changed, false);
});
