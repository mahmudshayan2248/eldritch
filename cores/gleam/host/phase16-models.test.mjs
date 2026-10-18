// Phase 16: deterministic protocol, workflow, state machine and queue checks.
import test from "node:test";
import assert from "node:assert/strict";
import * as events from "./phase16/event-log.mjs";
import * as projections from "./phase16/event-projections.mjs";
import * as patches from "./phase16/document-diff.mjs";
import * as protocol from "./phase16/envelopes.mjs";
import * as runtime from "./phase16/offline-runtime.mjs";
import * as blueprints from "./phase16/workflow-blueprints.mjs";
import * as queue from "./phase16/queue-model.mjs";
import * as state from "./phase16/state-machines.mjs";
import * as lineage from "./phase16/data-lineage.mjs";
import * as quality from "./phase16/data-quality.mjs";
import * as vec from "./phase16/vector-math.mjs";
import * as reliability from "./phase16/reliability-math.mjs";
import * as quotas from "./phase16/rate-limits.mjs";
import * as network from "./phase16/network-topology.mjs";
import * as constraint from "./phase16/constraint-solver.mjs";
import * as placement from "./phase16/placement-planner.mjs";
const T = 1_700_000_000_000;

function sampleEvent(id, kind, at, payload = null, metadata = {}) {
  return { id, kind, at, payload, metadata };
}
function sampleLog() {
  return events.appendBatch(events.emptyLog("audit-test"), [
    sampleEvent("start-job", "task-created", T,
      { taskId: "job-one" }, { correlationId: "trace-one" }),
    sampleEvent("ready-job", "task-ready", T + 10,
      { taskId: "job-one" }, { correlationId: "trace-one" }),
    sampleEvent("claim-job", "task-claimed", T + 20,
      { taskId: "job-one" }, { correlationId: "trace-one",
        workerId: "worker-one" }),
    sampleEvent("finish-job", "task-finished", T + 50,
      { taskId: "job-one" }, { correlationId: "trace-one",
        workerId: "worker-one" }),
  ]).log;
}
function sampleTopology() {
  return { hosts: [
    { id: "main", roles: ["coordinator"], zone: "zone-a",
      trust: "private", capacity: 5 },
    { id: "backup", roles: ["worker"], zone: "zone-b",
      trust: "private", capacity: 4 },
    { id: "edge", roles: ["worker"], zone: "zone-c",
      trust: "isolated", capacity: 1 },
  ], links: [
    { id: "main-backup", from: "main", to: "backup",
      latencyMs: 12, bandwidth: 50, encrypted: true },
    { id: "backup-edge", from: "backup", to: "edge",
      latencyMs: 7, bandwidth: 20, encrypted: false },
  ] };
}
function sampleMachine() {
  return { name: "demo-machine",
    initial: "pending",
    states: ["pending", "approved", "finished", "rejected"],
    final: ["finished", "rejected"],
    transitions: [
      { id: "approve", from: "pending", to: "approved",
        event: "approved" },
      { id: "reject", from: "pending", to: "rejected",
        event: "rejected" },
      { id: "finish", from: "approved", to: "finished",
        event: "completed" },
    ] };
}
function sampleLineage() {
  const h = value => value.repeat(64);
  return { assets: [
    { id: "raw", contentHash: h("a"), classifications: ["internal"] },
    { id: "clean", contentHash: h("b"), classifications: ["internal"] },
    { id: "report", contentHash: h("c"), classifications: ["public"] },
  ], transforms: [
    { id: "cleaning", algorithm: "normalize",
      inputs: ["raw"], outputs: ["clean"], approved: true },
    { id: "reporting", algorithm: "summarize",
      inputs: ["clean"], outputs: ["report"], approved: false },
  ] };
}

test("append-only event chain proves identity and rejects content changes", () => {
  const log = sampleLog();
  assert.equal(log.events.length, 4);
  assert.equal(events.normalizeLog(log).head, log.head);
  assert.equal(events.readEvents(log, 2, 2).entries.length, 2);
  assert.equal(events.readEvents(log, 2, 2).next, 4);
  assert.equal(events.eventAt(log, 4).id, "finish-job");
  assert.equal(events.logStatistics(log).counts["task-created"], 1);
  assert.equal(events.verifyEventProof(log, 4, log.head), true);
  assert.equal(events.compactEventIndex(log).count, 4);
  assert.equal(events.queryIndex(log, events.compactEventIndex(log),
    "task-finished").length, 1);
  const forged = structuredClone(log);
  forged.events[2].payload.taskId = "different";
  assert.throws(() => events.normalizeLog(forged), /checksum/);
});

test("duplicate event id is idempotent only for identical content", () => {
  const log = sampleLog();
  const identical = events.appendEvent(log, sampleEvent(
    "start-job", "task-created", T,
    { taskId: "job-one" }));
  assert.equal(identical.duplicate, true);
  assert.equal(identical.log.head, log.head);
  assert.throws(() => events.appendEvent(log, sampleEvent(
    "start-job", "task-created", T,
    { taskId: "job-two" })), /different payload/);
  assert.throws(() => events.appendEvent(log, sampleEvent(
    "late-entry", "task-failed", T - 1, {})), /monotonic/);
});

test("event projections correlate trace and preserve finished task state", () => {
  const log = sampleLog();
  assert.equal(events.replayTasks(log).tasks[0].status, "done");
  assert.equal(projections.correlate(log)[0].count, 4);
  assert.equal(projections.latencyBetween(log,
    "task-created", "task-finished").count, 1);
  assert.equal(projections.taskSankey(log).statuses.done, 1);
  assert.equal(projections.eventEntropy(log), 2);
  assert.equal(projections.countByWorker(log)[0].completions, 1);
  assert.equal(projections.timeline(log).length, 4);
  assert.equal(projections.anomalyIndicators(log).failures, 0);
  assert.equal(projections.projectionFingerprint(log).stream, "audit-test");
});

test("diff, patch, optimistic replay and three-way merge preserve documents", () => {
  const base = { a: { x: 1 }, b: 2 };
  const target = { a: { x: 5, y: 6 }, c: 7 };
  const diff = patches.diffDocuments(base, target);
  assert.equal(patches.verifyPatch(base, target, diff).valid, true);
  const inverse = patches.invertPatch(base, diff);
  assert.equal(patches.verifyPatch(target, base, inverse).valid, true);
  const optimistic = patches.createOptimisticPatch(base, target);
  assert.deepEqual(patches.applyOptimisticPatch(base, optimistic), target);
  assert.throws(() => patches.applyOptimisticPatch(
    { a: { x: 9 }, b: 2 }, optimistic), /base changed/);
  const merged = patches.threeWayMerge({ a: 1, b: 2 },
    { a: 9, b: 2 }, { a: 1, b: 4 });
  assert.deepEqual(merged.value, { a: 9, b: 4 });
  assert.equal(patches.threeWayMerge({ a: 1 },
    { a: 2 }, { a: 3 }).merged, false);
});

test("versioned envelope proof and replay guard reject stale sequences", () => {
  const header = { protocol: "eldritch.offline/v1",
    sender: "worker-one", recipient: "coordinator",
    senderRole: "worker", type: "health-report",
    messageId: "message-one", issuedAt: T,
    expiresAt: T + 10_000, sequence: 1 };
  const envelope = protocol.constructEnvelope(header, { energy: 99 });
  assert.equal(protocol.verifyEnvelope(envelope, T + 1)
    .payload.energy, 99);
  const first = protocol.guardEnvelope(protocol.replayGuard(),
    envelope, T + 1);
  assert.equal(first.admitted, true);
  assert.equal(protocol.guardEnvelope(first.guard,
    envelope, T + 1).duplicate, true);
  assert.throws(() => protocol.verifyEnvelope(envelope, T + 10_001),
    /expired/);
  const forged = structuredClone(envelope);
  forged.payload.energy = 0;
  assert.throws(() => protocol.verifyEnvelope(forged, T + 2), /digest/);
});

test("capability negotiation uses intersection and strict payload budget", () => {
  const first = { protocol: "eldritch.offline/v1",
    types: ["hello", "health-report"],
    features: ["metrics", "heartbeat"], maxPayloadBytes: 8192,
    maxInflight: 3 };
  const second = { protocol: "eldritch.offline/v1",
    types: ["health-report", "task-proposal"],
    features: ["metrics"], maxPayloadBytes: 4096,
    maxInflight: 7 };
  const agreed = protocol.negotiateCapabilities(first, second);
  assert.equal(agreed.compatible, true);
  assert.deepEqual(agreed.types, ["health-report"]);
  assert.deepEqual(agreed.features, ["metrics"]);
  assert.equal(agreed.maxPayloadBytes, 4096);
  assert.equal(agreed.maxInflight, 3);
});

test("offline registry exposes only explicitly allowed pure capabilities", () => {
  const list = runtime.listOfflineCapabilities();
  assert.ok(list.length >= 70);
  assert.ok(list.every(item => item.effect === "pure" &&
    !item.network && !item.filesystem && !item.remoteExecution));
  assert.throws(() => runtime.invokeOffline("process.exec", {},
    {}), /not registered/);
  assert.equal(runtime.invokeOffline("stats.mean", [2, 4, 6]), 4);
  assert.equal(runtime.describeCapability("search.rank").network, false);
});

test("offline interpreter executes referenced step outputs deterministically", () => {
  const program = { schema: 1, steps: [
    { id: "index", capability: "search.build",
      input: [
        { id: "first", title: "heartbeat", body: "worker health" },
        { id: "second", title: "journal", body: "audit history" },
      ] },
    { id: "rank", capability: "search.rank",
      from: "index", args: { query: "heartbeat" } },
  ] };
  const result = runtime.runOfflineProgram(program, { now: T });
  assert.equal(result.instructions, 2);
  assert.equal(result.output[0].id, "first");
  assert.equal(result.networkCalls, 0);
  assert.equal(result.writes, 0);
  assert.equal(result.externalExecution, false);
  assert.equal(runtime.inspectOfflineProgram(program).requiresNetwork, false);
  assert.deepEqual(runtime.runOfflineProgram(program,
    { now: T }), result);
  assert.throws(() => runtime.validateProgram({ schema: 1, steps: [
    { id: "a", capability: "stats.mean",
      from: "missing" },
  ] }), /completed earlier/);
});

test("blueprints require fingerprint match and never authorize external work", () => {
  const blueprint = blueprints.numericProfileBlueprint(
    "profile", [4, 5, 6]);
  assert.equal(blueprints.explainBlueprint(blueprint).requiresFiles, false);
  assert.equal(blueprints.executeBlueprint(blueprint)
    .result.output.mean, 5);
  assert.equal(blueprints.executeBlueprint(blueprint)
    .changedExternalState, false);
  const changed = structuredClone(blueprint);
  changed.program.steps[0].input = [1, 1, 1];
  assert.throws(() => blueprints.executeBlueprint(changed), /changed/);
  assert.equal(blueprints.blueprintCatalog().length, 10);
});

test("queue model fences expired claims and prevents double completion", () => {
  let model = queue.emptyQueue({ leaseMs: 1000, maxAttempts: 3 });
  model = queue.enqueue(model, { id: "job-one",
    payload: { numbers: [1, 2] } }).queue;
  const claim = queue.claim(model, "worker-one", T);
  assert.equal(claim.claimed.fence, 1);
  const reused = queue.claim(claim.queue, "worker-one", T + 1);
  assert.equal(reused.reused, true);
  const expire = queue.expireLeases(claim.queue, T + 1001);
  assert.equal(expire.fenced, 1);
  assert.throws(() => queue.complete(expire.queue, "job-one",
    "worker-one", 1, { ok: true }, T + 2000), /Lease no longer active/);
  const second = queue.claim(expire.queue, "worker-two",
    T + 10_000);
  assert.equal(second.claimed.fence, 2);
  const completed = queue.complete(second.queue, "job-one",
    "worker-two", 2, { ok: true }, T + 10_001);
  assert.equal(completed.completed, true);
  assert.equal(queue.complete(completed.queue, "job-one",
    "worker-two", 2, { ok: true }, T + 10_002).duplicate, true);
  assert.equal(queue.queueSummary(completed.queue).counts.done, 1);
});

test("state machine accepted traces verify and unreachable states are detected", () => {
  const machine = sampleMachine();
  const started = state.initialState(machine, { review: true });
  const approve = state.dispatchMachine(machine, started,
    "approved", T);
  assert.equal(approve.accepted, true);
  const finish = state.dispatchMachine(machine, approve.state,
    "completed", T + 1);
  assert.equal(finish.state.state, "finished");
  assert.equal(state.verifyMachineHistory(machine, finish.state)
    .verified, true);
  assert.equal(state.deadStates(machine).length, 0);
  assert.equal(state.deadEndStates(machine).length, 0);
  assert.equal(state.machineDiagnostics(machine).states, 4);
  const replay = state.replayMachine(machine, [
    { event: "approved", at: T },
    { event: "completed", at: T + 1 },
  ]);
  assert.equal(replay.complete, true);
});

test("lineage graph detects ancestors, impact and missing operator approval", () => {
  const doc = sampleLineage();
  assert.deepEqual(lineage.topologicalAssets(lineage.normalizeLineage(doc)),
    ["raw", "clean", "report"]);
  assert.deepEqual(lineage.allAncestors(doc, "report"), ["clean", "raw"]);
  assert.deepEqual(lineage.allDescendants(doc, "raw"), ["clean", "report"]);
  assert.equal(lineage.lineageEvidence(doc, "report")
    .unapprovedTransforms.length, 1);
  assert.equal(lineage.assetBlastRadius(doc, "raw").affectedCount, 2);
  assert.equal(lineage.lineageDiagnostics(doc).risk, "review");
});

test("table quality reports missing, schema drift and reference integrity", () => {
  const rows = [
    { id: 1, score: 2, team: "a" },
    { id: 2, score: null, team: "b" },
    { id: 3, score: 5, team: "a" },
  ];
  assert.equal(quality.columnProfile(rows, "score").missing, 1);
  assert.equal(quality.findMissing(rows).length, 1);
  assert.equal(quality.datasetProfile(rows).columns, 3);
  assert.equal(quality.previewImpute(rows, "score", "median")
    .rows[1].score, 3.5);
  assert.equal(rows[1].score, null);
  assert.equal(quality.validateColumn(rows,
    { column: "id", type: "number", required: true }).valid, true);
  assert.equal(quality.dataQualityGate(rows, [
    { column: "score", required: true },
  ]).pass, false);
  assert.equal(quality.schemaDrift(rows,
    [{ id: 1, score: "changed", team: "a" }]).compatible, false);
});

test("vector similarities and sparse term representation are bounded", () => {
  assert.equal(vec.dot([1, 2], [3, 4]), 11);
  assert.equal(vec.euclidean([0, 0], [3, 4]), 5);
  assert.equal(vec.manhattan([0, 0], [3, 4]), 7);
  assert.equal(vec.cosine([1, 0], [0, 1]), 0);
  assert.deepEqual(vec.normalize([0, 0]), [0, 0]);
  assert.deepEqual(vec.centroid([[0, 2], [2, 4]]), [1, 3]);
  assert.equal(vec.nearestVectors([1, 0],
    [[0, 1], [1, 0]])[0].index, 1);
  assert.deepEqual(vec.termVector("blue blue red"),
    { blue: 2, red: 1 });
  assert.equal(vec.overlapCoefficients(
    { x: 1, y: 1 }, { x: 1, z: 1 }).common, 1);
});

test("reliability reports error budgets without concealing empty observations", () => {
  const samples = [
    { at: T, ok: true, durationMs: 5 },
    { at: T + 1000, ok: false, durationMs: 200 },
    { at: T + 2000, ok: true, durationMs: 30 },
  ];
  assert.equal(reliability.serviceLevel(samples, 0.9).failures, 1);
  assert.equal(reliability.serviceLevel([], 0.9).met, null);
  assert.equal(reliability.percentileLatency(samples).length, 4);
  assert.equal(reliability.burnRate(samples, 0.9,
    { start: T, end: T + 3000 }).observations, 3);
  assert.equal(reliability.meanTimeToRecovery(samples).recoveries, 1);
  assert.ok(reliability.confidenceUptime(samples).lower >= 0);
  assert.equal(reliability.incidentSummary(samples).length, 1);
});

test("token quotas, rolling windows and retry cadence stay deterministic", () => {
  const bucket = { capacity: 5, tokens: 4,
    refill: 2, periodMs: 1000, updatedAt: 0 };
  const spent = quotas.spendTokens(bucket, 3, 0);
  assert.equal(spent.permitted, true);
  assert.equal(spent.remaining, 1);
  assert.equal(quotas.refillBucket(spent.bucket, 2000).bucket.tokens, 5);
  assert.equal(quotas.spendTokens(bucket, 5, 0).permitted, false);
  assert.equal(quotas.admitRollingWindow({
    limit: 1, intervalMs: 1000, events: [],
  }, T).permitted, true);
  assert.deepEqual(quotas.retrySchedule({ baseMs: 1000 }, 3, T)
    .map(item => item.waitMs), [1000, 2000, 4000]);
  const result = quotas.checkQuotas({ cpu: bucket },
    { cpu: 2 }, 0);
  assert.equal(result.approved, true);
});

test("topology routes and offline failure previews never probe network", () => {
  const graph = sampleTopology();
  const route = network.shortestRoute(graph, "main", "edge");
  assert.equal(route.reachable, true);
  assert.equal(route.latencyMs, 19);
  assert.deepEqual(route.hosts, ["main", "backup", "edge"]);
  assert.equal(network.shortestRoute(graph, "main", "edge",
    { encryptionRequired: true }).reachable, false);
  assert.equal(network.topologyDiagnostics(graph).networkProbes, 0);
  assert.equal(network.simulateHostFailure(graph, "backup")
    .hypothetical, true);
  assert.equal(network.placementCandidates(graph, "worker").length, 2);
});

test("finite constraint solver respects bound, all-different and sum", () => {
  const problem = { variables: [
    { id: "left", domain: [1, 2, 3] },
    { id: "right", domain: [1, 2, 3] },
  ], constraints: [
    { kind: "all-different", fields: ["left", "right"] },
    { kind: "sum-eq", fields: ["left", "right"], value: 4 },
  ] };
  const solved = constraint.solveConstraints(problem, { limit: 10 });
  assert.equal(solved.truncated, false);
  assert.equal(solved.solutions.length, 2);
  assert.equal(constraint.satisfiable(problem).satisfiable, true);
  assert.equal(constraint.evaluateAssignment(problem,
    { left: 1, right: 3 }).valid, true);
  assert.equal(constraint.evaluateAssignment(problem,
    { left: 2, right: 2 }).valid, false);
  assert.equal(constraint.subsetSum([1, 2, 5], 3).length, 1);
});

test("hypothetical placement preserves trust and capacity", () => {
  const model = { hosts: [
    { id: "trusted", trust: "private",
      roles: ["worker"], zone: "a", resources: { cpu: 4 } },
    { id: "untrusted", trust: "public",
      roles: ["worker"], zone: "b", resources: { cpu: 8 } },
  ], jobs: [
    { id: "task-one", demand: { cpu: 2 },
      requiredRoles: ["worker"], trustRequired: "private" },
  ] };
  const planned = placement.planPlacement(model);
  assert.deepEqual(planned.assigned,
    [{ job: "task-one", host: "trusted" }]);
  assert.equal(planned.readOnly, true);
  assert.equal(planned.applied, false);
  assert.equal(placement.failoverPlacement(model,
    ["trusted"]).placement.assigned.length, 0);
  assert.equal(placement.deploymentRiskPreview(model)
    .readyToDeploy, false);
});
