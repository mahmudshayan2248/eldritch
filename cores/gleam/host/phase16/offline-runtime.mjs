// Explicit allowlisted pure capability runner; never evaluates code or performs I/O.
import {
  LIMITS, assert, boundedArray, boundedOutput, digest,
  getAt, identifier, integer, object, safeClone, text,
} from "./primitives.mjs";
import * as primitives from "./primitives.mjs";
import * as policies from "./policies.mjs";
import * as graph from "./task-graph.mjs";
import * as resources from "./resource-ledger.mjs";
import * as temporal from "./temporal.mjs";
import * as words from "./text-analysis.mjs";
import * as statistics from "./statistics.mjs";
import * as tables from "./tables.mjs";
import * as knowledge from "./knowledge-graph.mjs";
import * as search from "./search-index.mjs";
import * as events from "./event-log.mjs";
import * as projections from "./event-projections.mjs";
import * as patches from "./document-diff.mjs";
import * as envelopes from "./envelopes.mjs";

const FUNCTIONS = new Map();
function register(name, execute, options = {}) {
  identifier(name, "capability");
  assert(typeof execute === "function", "E_CAP_FN", "Capability missing");
  assert(!FUNCTIONS.has(name), "E_CAP_DUP", "Duplicate capability");
  FUNCTIONS.set(name, { name, execute,
    description: options.description ?? name,
    version: 1, effect: "pure", network: false,
    filesystem: false, remoteExecution: false });
}
register("json.clone", ({ input }) => primitives.safeClone(input));
register("json.digest", ({ input }) => primitives.digest(input));
register("json.get", ({ input, args }) =>
  primitives.getAt(input, args.path, null));
register("json.set", ({ input, args }) =>
  primitives.setAt(input, args.path, args.value));
register("json.remove", ({ input, args }) =>
  primitives.removeAt(input, args.path));
register("json.merge", ({ input, args }) =>
  primitives.mergeObjects(input, args.value));
register("json.equal", ({ input, args }) =>
  primitives.deepEqual(input, args.value));
register("json.patch", ({ input, args }) =>
  patches.applyPatch(input, args.operations));
register("json.diff", ({ input, args }) =>
  patches.diffDocuments(input, args.other));
register("json.merge-three-way", ({ input, args }) =>
  patches.threeWayMerge(input, args.ours, args.theirs));
register("policy.evaluate", ({ input, args }) =>
  policies.evaluatePredicate(args.predicate, input));
register("policy.decide", ({ input, args }) =>
  policies.decide(args.policy, input));
register("policy.filter", ({ input, args }) =>
  policies.filterByPolicy(input, args.policy));
register("dag.normalize", ({ input }) =>
  graph.normalizeGraph(input));
register("dag.plan", ({ input, args }) =>
  graph.planReady(input, args));
register("dag.summary", ({ input }) =>
  graph.graphSummary(input));
register("dag.levels", ({ input }) =>
  graph.graphLevels(input));
register("dag.critical-path", ({ input }) =>
  graph.criticalPath(input));
register("dag.impact", ({ input, args }) =>
  graph.graphImpact(input, args.id));
register("resource.usage", ({ input }) =>
  resources.resourceUsage(input));
register("resource.reserve", ({ input, args }) =>
  resources.reserve(input, args));
register("resource.release", ({ input, args }) =>
  resources.release(input, args.id));
register("resource.admit", ({ input, args }) =>
  resources.batchAdmit(input, args.requests, args));
register("resource.fair", ({ input, args }) =>
  resources.fairAllocate(input, args.requests));
register("resource.scenario", ({ input, args }) =>
  resources.capacityScenario(input, args.changes));
register("time.parts", ({ input }) =>
  temporal.utcParts(input));
register("time.format", ({ input }) =>
  temporal.utcFormat(input));
register("time.week", ({ input }) =>
  temporal.isoWeek(input));
register("time.beginning", ({ input, args }) =>
  temporal.beginningOf(input, args.unit));
register("time.slot", ({ input }) =>
  temporal.findAvailableSlot(input));
register("time.recurrence", ({ input }) =>
  temporal.expandRecurrence(input));
register("time.conflicts", ({ input }) =>
  temporal.scheduleConflicts(input));
register("text.tokens", ({ input, args }) =>
  words.tokenizeText(input, args));
register("text.frequency", ({ input, args }) =>
  words.wordFrequencies(input, args));
register("text.ngrams", ({ input, args }) =>
  words.ngrams(input, args.size ?? 2));
register("text.keywords", ({ input, args }) =>
  words.extractKeywords(input, args));
register("text.summary", ({ input, args }) =>
  words.summaryCandidates(input, args.count ?? 3));
register("text.fingerprint", ({ input }) =>
  words.textFingerprint(input));
register("text.closest", ({ input, args }) =>
  words.closestText(input, args.candidates, args));
register("text.excerpts", ({ input, args }) =>
  words.excerptMatches(input, args.query,
    args.radius ?? 48, args.limit ?? 20));
register("stats.summary", ({ input }) =>
  statistics.summarize(input));
register("stats.mean", ({ input }) =>
  statistics.mean(input));
register("stats.median", ({ input }) =>
  statistics.median(input));
register("stats.mode", ({ input }) =>
  statistics.mode(input));
register("stats.quantile", ({ input, args }) =>
  statistics.quantile(input, args.probability));
register("stats.regression", ({ input, args }) =>
  statistics.linearRegression(input, args.target));
register("stats.moving-average", ({ input, args }) =>
  statistics.movingAverage(input, args.window));
register("stats.z-score", ({ input }) =>
  statistics.zScores(input));
register("stats.outliers", ({ input, args }) =>
  statistics.outliersIqr(input, args.multiplier ?? 1.5));
register("table.fields", ({ input }) =>
  tables.fields(input));
register("table.project", ({ input, args }) =>
  tables.projectRows(input, args.columns));
register("table.filter", ({ input, args }) =>
  tables.filterRows(input, args.predicate));
register("table.sort", ({ input, args }) =>
  tables.orderRows(input, args.keys));
register("table.distinct", ({ input, args }) =>
  tables.distinctRows(input, args.columns ?? null));
register("table.join", ({ input, args }) =>
  tables.joinRows(input, args.right, args));
register("table.group", ({ input, args }) =>
  tables.groupRows(input, args.columns));
register("table.aggregate", ({ input, args }) =>
  tables.aggregateRows(input, args.keys, args.metrics));
register("table.pivot", ({ input, args }) =>
  tables.pivotRows(input, args.rowKey, args.columnKey,
    args.valueKey, args.aggregation));
register("table.unique-key", ({ input, args }) =>
  tables.validateUniqueKey(input, args.columns));
register("knowledge.normalize", ({ input }) =>
  knowledge.normalizeKnowledge(input));
register("knowledge.diagnostics", ({ input }) =>
  knowledge.graphDiagnostics(input));
register("knowledge.neighbors", ({ input, args }) =>
  knowledge.neighbors(input, args.id, args));
register("knowledge.shortest-path", ({ input, args }) =>
  knowledge.shortestPath(input, args.from, args.to));
register("knowledge.components", ({ input }) =>
  knowledge.connectedComponents(input));
register("knowledge.centrality", ({ input }) =>
  knowledge.degreeCentrality(input));
register("knowledge.merge", ({ input, args }) =>
  knowledge.mergeKnowledge(input, args.other));
register("search.build", ({ input, args }) =>
  search.buildIndex(input, args));
register("search.rank", ({ input, args }) =>
  search.rankSearch(input, args.query, args));
register("search.boolean", ({ input, args }) =>
  search.booleanSearch(input, args.query));
register("search.suggest", ({ input, args }) =>
  search.suggestTerms(input, args.prefix, args.limit ?? 16));
register("search.diagnostics", ({ input }) =>
  search.indexDiagnostics(input));
register("events.normalize", ({ input }) =>
  events.normalizeLog(input));
register("events.append", ({ input, args }) =>
  events.appendBatch(input, args.events));
register("events.stats", ({ input }) =>
  events.logStatistics(input));
register("events.timeline", ({ input, args }) =>
  projections.timeline(input, args));
register("events.correlate", ({ input }) =>
  projections.correlate(input));
register("events.rates", ({ input, args }) =>
  projections.eventRates(input, args.quantum ?? 60_000));
register("events.anomalies", ({ input }) =>
  projections.anomalyIndicators(input));
register("protocol.construct", ({ input, args }) =>
  envelopes.constructEnvelope(args.header, input));
register("protocol.verify", ({ input, args }) =>
  envelopes.verifyEnvelope(input, args.now));
register("protocol.negotiate", ({ input, args }) =>
  envelopes.negotiateCapabilities(input, args.remote));

export function listOfflineCapabilities() {
  return [...FUNCTIONS.values()].sort((a, b) =>
    a.name.localeCompare(b.name)).map(({
    name, description, version, effect, network,
    filesystem, remoteExecution,
  }) => ({ name, description, version, effect,
    network, filesystem, remoteExecution }));
}
export function describeCapability(name) {
  const key = identifier(name);
  const row = FUNCTIONS.get(key);
  assert(row !== undefined, "E_CAP_UNKNOWN",
    "Capability is not allowlisted");
  return { name: row.name, description: row.description,
    version: row.version, effect: row.effect, network: false,
    filesystem: false, remoteExecution: false };
}
export function invokeOffline(name, input, args = {}) {
  const key = identifier(name);
  const entry = FUNCTIONS.get(key);
  assert(entry !== undefined, "E_CAP_UNKNOWN",
    "Capability not registered");
  const controlledInput = safeClone(input);
  const controlledArgs = safeClone(object(args, "arguments"));
  const output = entry.execute({ input: controlledInput, args: controlledArgs });
  return boundedOutput(output);
}
export function normalizeInstruction(raw) {
  object(raw, "instruction");
  const id = identifier(raw.id);
  const capability = identifier(raw.capability);
  assert(FUNCTIONS.has(capability), "E_CAP_UNKNOWN",
    "Program references an unsupported capability");
  const input = Object.hasOwn(raw, "input") ?
    safeClone(raw.input) : null;
  const from = raw.from === undefined ? null :
    identifier(raw.from, "source instruction");
  const select = raw.select ?? "";
  if (from !== null) text(select, 512);
  assert(from === null || !Object.hasOwn(raw, "input"),
    "E_CAP_SOURCE", "Instruction cannot have input and reference");
  const args = safeClone(object(raw.args ?? {}));
  return { id, capability, input, from, select, args };
}
export function validateProgram(program) {
  object(program, "program");
  assert(program.schema === 1, "E_PROGRAM_SCHEMA",
    "Unsupported program schema");
  const steps = boundedArray(program.steps, LIMITS.maxInstructions,
    "instructions").map(normalizeInstruction);
  const seen = new Set();
  for (const step of steps) {
    assert(!seen.has(step.id), "E_PROGRAM_ID", "Duplicate step");
    if (step.from !== null) {
      assert(seen.has(step.from), "E_PROGRAM_ORDER",
        "Source step must have completed earlier");
    }
    seen.add(step.id);
  }
  return { schema: 1, steps };
}
export function runOfflineProgram(raw, options = {}) {
  const program = validateProgram(raw);
  object(options);
  const limit = integer(options.maxSteps ?? LIMITS.maxInstructions,
    1, LIMITS.maxInstructions, "program step budget");
  assert(program.steps.length <= limit, "E_PROGRAM_BUDGET",
    "Program exceeds step budget");
  const state = new Map();
  const results = [];
  const started = options.now === undefined ? null :
    integer(options.now, 0, Number.MAX_SAFE_INTEGER);
  let instructions = 0;
  for (const step of program.steps) {
    const reference = step.from === null ? step.input :
      getAt(state.get(step.from), step.select);
    assert(reference !== undefined, "E_PROGRAM_REFERENCE",
      "Program source path unavailable");
    const output = invokeOffline(step.capability, reference, step.args);
    state.set(step.id, output);
    results.push({ id: step.id, capability: step.capability,
      outputHash: digest(output) });
    instructions++;
  }
  const outputId = options.outputId === undefined ?
    program.steps.at(-1)?.id : identifier(options.outputId);
  assert(outputId === undefined || state.has(outputId),
    "E_PROGRAM_OUTPUT", "Requested output not produced");
  return {
    schema: 1,
    instructions,
    readOnly: true,
    networkCalls: 0,
    writes: 0,
    externalExecution: false,
    started,
    trace: results,
    output: outputId ? state.get(outputId) : null,
    programHash: digest(program),
  };
}
export function inspectOfflineProgram(raw) {
  const program = validateProgram(raw);
  const capabilities = [...new Set(program.steps
    .map(step => step.capability))].sort();
  return {
    steps: program.steps.length,
    capabilities,
    dependencies: program.steps.filter(step =>
      step.from !== null).map(step => ({
      step: step.id, after: step.from, path: step.select,
    })),
    inputBytes: Buffer.byteLength(JSON.stringify(program)),
    requiresNetwork: false,
    requiresFiles: false,
    requiresWorker: false,
    approvedExecution: false,
    readOnly: true,
  };
}
