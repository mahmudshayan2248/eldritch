// Phase16 analytics: metric rules, experimental evaluation, retention and privacy.
import test from "node:test";
import assert from "node:assert/strict";
import * as metrics from "./phase16/observability.mjs";
import * as experiment from "./phase16/experiment-lab.mjs";
import * as memory from "./phase16/memory-planner.mjs";
import * as privacy from "./phase16/privacy-controls.mjs";
import * as formats from "./phase16/data-formats.mjs";
import * as reasoning from "./phase16/graph-reasoning.mjs";
import * as knowledge from "./phase16/knowledge-graph.mjs";
import * as offline from "./phase16/offline-runtime.mjs";
const NOW = 1_700_000_000_000;

const metricsInput = [
  { name: "cpu", at: NOW, value: 20, dimensions: { worker: "a" } },
  { name: "cpu", at: NOW + 1000, value: 25, dimensions: { worker: "a" } },
  { name: "cpu", at: NOW + 2000, value: 91, dimensions: { worker: "a" } },
  { name: "memory", at: NOW, value: 60 },
  { name: "memory", at: NOW + 1000, value: 70 },
  { name: "memory", at: NOW + 2000, value: 80 },
];

const study = { id: "sandbox-comparison",
  candidates: [
    { id: "baseline", approved: true, budget: 10,
      objective: "maximize", parameters: { attempts: 2 } },
    { id: "candidate", approved: true, budget: 10,
      objective: "maximize", parameters: { attempts: 3 } },
    { id: "unreviewed", approved: false, budget: 10,
      objective: "maximize", parameters: { attempts: 4 } },
  ],
  trials: [
    { id: "trial-one", candidate: "baseline", seed: 1, score: 3, cost: 1 },
    { id: "trial-two", candidate: "baseline", seed: 2, score: 4, cost: 1 },
    { id: "trial-three", candidate: "baseline", seed: 3, score: 4, cost: 1 },
    { id: "trial-four", candidate: "candidate", seed: 1, score: 5, cost: 1 },
    { id: "trial-five", candidate: "candidate", seed: 2, score: 6, cost: 1 },
    { id: "trial-six", candidate: "candidate", seed: 3, score: 6, cost: 1 },
    { id: "trial-seven", candidate: "unreviewed", seed: 1,
      score: 20, cost: 1 },
  ],
};
const memories = [
  { id: "first-memory", title: "Coordinator health",
    body: "worker heartbeat is recent", createdAt: NOW - 1000,
    importance: 90, level: "internal", tags: ["ops"],
    source: "local-test" },
  { id: "second-memory", title: "Sensitive credential",
    body: "private restricted notes", createdAt: NOW - 10_000,
    importance: 100, level: "restricted", tags: ["secret"],
    source: "local-test" },
  { id: "third-memory", title: "Ancient notes",
    body: "unreviewed old information", createdAt: NOW - 1_000_000,
    lastAccessedAt: NOW - 1_000_000,
    importance: 1, expiresAt: NOW - 5000,
    level: "internal", source: "unknown" },
];

const inferenceGraph = { entities: [
  { id: "host", labels: ["Mac Mini"] },
  { id: "worker", labels: ["Linux worker"] },
  { id: "task", labels: ["Task"] },
], relations: [
  { id: "host-worker", from: "host", to: "worker",
    kind: "coordinates", confidence: 0.9, sources: ["mesh-log"] },
  { id: "worker-task", from: "worker", to: "task",
    kind: "executes", confidence: 0.8, sources: ["receipt"] },
] };
const inferenceRules = [
  { id: "indirect-execution", conclusion: "indirectly-executes",
    premises: ["coordinates", "executes"], confidenceFactor: 0.75 },
];

test("metric profiles use time ordering and explicit per-series labels", () => {
  const rows = metrics.normalizeMetrics(metricsInput);
  assert.equal(rows[0].name, "cpu");
  assert.equal(rows[0].at, NOW);
  assert.deepEqual(metrics.metricDiagnostics(rows).series,
    ["cpu", "memory"]);
  const summary = metrics.metricSummary(rows);
  assert.equal(summary.length, 2);
  assert.equal(summary[0].count + summary[1].count, 6);
  assert.equal(metrics.groupMetrics(rows, ["name"]).length, 2);
  assert.equal(metrics.aggregateByWindow(rows, 1000).length, 6);
  assert.ok(metrics.metricDiagnostics(rows).fingerprint.length === 64);
});

test("metric alarms reject invalid bounds and never trigger from sparse data", () => {
  const rule = { id: "high-cpu", metric: "cpu", operator: "gt",
    threshold: 90, minimumSamples: 1, horizonMs: 5000 };
  assert.equal(metrics.alarmCondition(rule, 91), true);
  assert.equal(metrics.alarmCondition(rule, 20), false);
  const reports = metrics.evaluateAlarms(metricsInput,
    [rule], NOW + 3000);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].firing, true);
  assert.equal(reports[0].readOnly, true);
  assert.equal(metrics.evaluateAlarms([], [rule], NOW)[0].firing, false);
  assert.throws(() => metrics.normalizeAlarm({
    ...rule, operator: "evaluate",
  }), /Unsupported/);
  assert.throws(() => metrics.normalizeAlarm({
    ...rule, operator: "inside", second: 30,
  }), /Invalid double threshold/);
});

test("metric anomaly logic detects stale feeds and artificial step changes", () => {
  const stale = metrics.detectStaleMetrics(metricsInput,
    NOW + 500_000, 90_000);
  assert.equal(stale.length, 2);
  assert.deepEqual(stale.map(item => item.name),
    ["cpu", "memory"]);
  const shifted = Array.from({ length: 12 }, (_, index) => ({
    name: "queue-depth", at: NOW + index * 1000,
    value: index < 6 ? 1 : 100,
  }));
  const jumps = metrics.detectStepChange(shifted, 3);
  assert.equal(jumps.length, 1);
  assert.equal(jumps[0].code, "step-change");
  assert.equal(metrics.compareMetricWindows(metricsInput, "cpu",
    { start: NOW, end: NOW + 2000 },
    { start: NOW + 2000, end: NOW + 3000 }).causal, false);
});

test("paired experiment preview never claims statistical certainty", () => {
  assert.equal(experiment.normalizeExperiment(study).trials.length, 7);
  const pairs = experiment.pairedDifferences(study,
    "baseline", "candidate");
  assert.equal(pairs.comparableSeeds, 3);
  assert.ok(pairs.summary.mean > 0);
  const preview = experiment.promotionPreview(study,
    "baseline", "candidate");
  assert.equal(preview.comparableTrials, 3);
  assert.equal(preview.approvedForReview, true);
  assert.equal(preview.automaticallyPromoted, false);
  assert.equal(preview.statisticallyProven, false);
  assert.equal(preview.externalDeployment, false);
});

test("unreviewed candidate cannot outrank approved trial outcomes", () => {
  const ranked = experiment.rankCandidates(study, {
    minimumTrials: 1,
  });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].id, "candidate");
  assert.equal(experiment.experimentBalance(study).balanced, false);
  assert.equal(experiment.experimentDiagnostics(study)
    .unapproved.includes("unreviewed"), true);
  assert.equal(experiment.auditExperiment(study).immutableInput, true);
  const split = experiment.holdoutPreview(study);
  assert.ok(split.validation.length >= 1);
  assert.equal(split.performedEvaluation, false);
});

test("experiment diagnostic requires all trials to reference candidates", () => {
  const forged = structuredClone(study);
  forged.trials[0].candidate = "unknown";
  assert.throws(() => experiment.normalizeExperiment(forged),
    /unknown candidate/);
  const duplicate = structuredClone(study);
  duplicate.candidates.push(structuredClone(duplicate.candidates[0]));
  assert.throws(() => experiment.normalizeExperiment(duplicate),
    /Duplicate candidate/);
  const invalid = structuredClone(study);
  invalid.trials[0].score = Infinity;
  assert.throws(() => experiment.normalizeExperiment(invalid),
    /finite score/);
});

test("memory retrieval excludes restricted records by default", () => {
  const retrieved = memory.retrieveMemory(memories,
    "worker heartbeat coordinator", NOW);
  assert.equal(retrieved.some(item =>
    item.id === "second-memory"), false);
  assert.equal(retrieved.some(item =>
    item.id === "first-memory"), true);
  assert.equal(retrieved.some(item =>
    item.id === "third-memory"), false);
  assert.equal(memory.memoryStats(memories, NOW).expiredCount, 1);
  assert.equal(memory.memoryPrivacyReview(memories).needsReview, true);
  assert.equal(memory.memoryPrivacyReview(memories)
    .restrictedCount, 1);
});

test("memory retention policy previews deletion without performing it", () => {
  const before = structuredClone(memories);
  const preview = memory.retentionPreview(memories, NOW);
  assert.deepEqual(preview.expired, ["third-memory"]);
  assert.equal(preview.deleted, 0);
  assert.equal(preview.automaticDeletion, false);
  assert.deepEqual(memories, before);
  assert.equal(memory.memoryCoverage(memories,
    ["ops", "secret"])[0].records, 1);
  assert.equal(memory.memoryTimeline(memories).length >= 1, true);
  assert.equal(memory.duplicateMemory(memories).length, 0);
});

test("memory merge refuses conflicting revisions and preserves originals", () => {
  const copy = structuredClone(memories);
  assert.equal(memory.previewMemoryMerge(memories, copy).merged, true);
  const edited = structuredClone(memories);
  edited[0].body = "changed";
  const attempt = memory.previewMemoryMerge(memories, edited);
  assert.equal(attempt.merged, false);
  assert.deepEqual(attempt.collisions, ["first-memory"]);
  assert.equal(attempt.writePerformed, false);
  const compared = memory.compareMemoryBanks(memories, edited);
  assert.deepEqual(compared.changed, ["first-memory"]);
});

test("security classification enforces no write-down to public data", () => {
  const restricted = { level: "restricted", compartments: ["secrets"] };
  const publicData = { level: "public" };
  assert.equal(privacy.mayFlow(restricted, publicData).allowed, false);
  assert.equal(privacy.mayFlow(publicData, restricted).allowed, true);
  const joined = privacy.joinClassification(
    { level: "internal" }, restricted);
  assert.equal(joined.level, "restricted");
  const met = privacy.meetClassification(
    { level: "internal" }, restricted);
  assert.equal(met.level, "internal");
  assert.equal(privacy.verifyMonotonicFlow([
    { level: "public" }, { level: "internal" },
    { level: "restricted" },
  ]).valid, true);
});

test("redaction preview denies credential flow without exporting it", () => {
  const row = { name: "ELDRITCH", token: "private-secret" };
  const labels = {
    name: { level: "public" },
    token: { level: "restricted", compartments: ["credentials"] },
  };
  const preview = privacy.redactFields(row, labels,
    { level: "public" });
  assert.equal(preview.record.name, "ELDRITCH");
  assert.equal(preview.record.token, "[REDACTED]");
  assert.equal(preview.redacted.length, 1);
  assert.equal(preview.released, false);
  assert.equal(preview.previewOnly, true);
  assert.equal(row.token, "private-secret");
});

test("heuristic secret scanner flags obvious markers but cannot export", () => {
  const flagged = privacy.privacyThreatScan({
    password: "my-password",
    contact: "person@example.test",
  });
  assert.equal(flagged.flagged, true);
  assert.ok(flagged.findings.some(item => item.code === "secret-field"));
  assert.ok(flagged.findings.some(item => item.code === "email-address"));
  assert.equal(flagged.automaticOutboundRelease, false);
  const decision = privacy.disclosureDecision({
    id: "request-one", recipient: "recipient",
    purpose: "review", requestedAt: NOW,
    classification: { level: "public" },
  }, { level: "restricted" });
  assert.equal(decision.dispatchAllowed, false);
  assert.equal(decision.approved, false);
});

test("CSV quoting and delimiters roundtrip with newlines and escaped quotes", () => {
  const records = [
    ["alpha", "b,eta", "line\nbreak"],
    ['quote "here"', "value", ""],
  ];
  const encoded = formats.writeCsv(records);
  assert.deepEqual(formats.parseCsv(encoded), records);
  assert.equal(formats.normalizeDialect().delimiter, ",");
  assert.equal(formats.parseCsv('"a","b"')[0][1], "b");
  assert.deepEqual(formats.csvToObjects("id,name\n1,Worker\n2,Coordinator"),
    [{ id: "1", name: "Worker" },
      { id: "2", name: "Coordinator" }]);
  assert.throws(() => formats.parseCsv('"unclosed'), /Unclosed/);
  assert.throws(() => formats.csvToObjects("a,a\nx,y"), /Duplicate/);
});

test("JSON Lines and property parsers never execute source text", () => {
  const records = [{ x: 1 }, { x: 2 }];
  const encoded = formats.writeJsonLines(records);
  assert.deepEqual(formats.parseJsonLines(encoded), records);
  assert.equal(formats.parseProperties("# comment\nport=3000\nmode=private")
    .port, "3000");
  assert.equal(formats.writeProperties({ mode: "private" }), "mode=private");
  assert.throws(() => formats.parseProperties("constructor=oops"),
    /Unsafe/);
  assert.throws(() => formats.parseJsonLines('{"broken":'),
    /Invalid JSON line/);
  assert.deepEqual(formats.parseDelimitedNumbers("1,2.5,-3"),
    [1, 2.5, -3]);
});

test("format conversion is preview-only and retains structured data", () => {
  const conversion = formats.previewFormatConversion(
    "id,name\n1,Worker", "csv", "jsonl");
  assert.equal(conversion.from, "csv");
  assert.equal(conversion.to, "jsonl");
  assert.equal(conversion.writtenToDisk, false);
  assert.deepEqual(formats.parseJsonLines(conversion.converted),
    [{ id: "1", name: "Worker" }]);
  assert.equal(formats.summarizeFormat(
    conversion.converted, "jsonl").records, 1);
});

test("knowledge inference carries relation IDs and marks every claim unapproved", () => {
  const preview = reasoning.inferRelations(inferenceGraph,
    inferenceRules);
  assert.equal(preview.totalCandidates, 1);
  assert.equal(preview.acceptedIntoKnowledge, 0);
  assert.equal(preview.requiresHumanReview, true);
  const proposal = preview.candidates[0];
  assert.equal(proposal.from, "host");
  assert.equal(proposal.to, "task");
  assert.equal(proposal.kind, "indirectly-executes");
  assert.ok(Math.abs(proposal.confidence - 0.54) < 1e-12);
  assert.equal(proposal.approved, false);
  assert.deepEqual(proposal.evidence,
    ["host-worker", "worker-task"]);
  assert.equal(reasoning.inferenceEvidence(inferenceGraph,
    proposal).verifiedReferences, true);
});

test("graph inference evidence cannot cite nonexistent relations", () => {
  const forged = { id: "forged-inference",
    evidence: ["unknown-relation"] };
  assert.throws(() => reasoning.inferenceEvidence(
    inferenceGraph, forged), /unavailable/);
  assert.equal(reasoning.connectivityHypothesis(inferenceGraph,
    "host", "task", inferenceRules).requiresReview, true);
  assert.equal(reasoning.inferenceDiagnostics(inferenceGraph,
    inferenceRules).persisted, 0);
  assert.equal(knowledge.graphDiagnostics(inferenceGraph)
    .provenanceGaps.length, 0);
});

test("all expanded runtime capabilities remain offline and deny arbitrary calls", () => {
  const names = offline.listOfflineCapabilities().map(item => item.name);
  for (const required of [
    "metrics.profile", "experiments.rank", "memory.retrieve",
    "privacy.redact", "format.csv.parse", "knowledge.infer",
  ]) {
    assert.ok(names.includes(required), "Missing capability " + required);
  }
  assert.ok(names.every(item => /^[a-z][a-z0-9_.-]+$/.test(item)));
  assert.equal(offline.invokeOffline("format.csv.parse", "a,b\n1,2").length,
    2);
  assert.equal(offline.invokeOffline("privacy.review",
    { password: "something" }).flagged, true);
  assert.equal(offline.describeCapability("knowledge.infer")
    .remoteExecution, false);
});
