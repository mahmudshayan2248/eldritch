// Phase 18 — bounded, owner-approved result-dependent mesh workflows.
// Pure validation/projection: no I/O, timers, workers, network, shell or AI.
// This module is called only by the existing single-host ledger coordinator.
import { createHash } from "node:crypto";
import { compilePlan, verifyCompiledPlan } from "./phase16-single-file.mjs";
import { validateWork, verifyResult, workFingerprint } from "./mesh-work.mjs";

export const WORKFLOW_STAGE_ACK = "STAGE_VERIFIED_RESULT_WORKFLOW";
export const WORKFLOW_STEP_ACK = "STEP_VERIFIED_RESULT_WORKFLOW";
export const MAX_WORKFLOWS = 8;
export const MAX_WORKFLOW_NODES = 16;
export const MAX_WORKFLOW_BATCH = 4;
const NAME = /^[a-z][a-z0-9-]{2,47}$/;
const NODE = /^[a-z][a-z0-9_-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const NUMERIC = ["min", "max", "mean", "variance", "count"];
const TEXT = ["wordCount", "uniqueWords", "characters"];
const types = new Set(["numeric_profile", "text_analysis"]);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sha = o => createHash("sha256").update(JSON.stringify(o)).digest("hex");
const time = n => Number.isSafeInteger(n) && n >= 0;
const allJobs = state => new Map([...state.jobs,
  ...(state.jobArchives ?? []).flatMap(page => page.jobs)].map(job => [job.key, job]));
const sample = (value, label) => {
  if (!Number.isFinite(value) || typeof value !== "number" ||
      Math.abs(value) > 100_000) throw Error(label + " exceeds bounded numeric work limits");
  return value;
};

export function workflowJobKey(digest, nodeId) {
  if (!HASH.test(digest) || !NODE.test(nodeId)) {
    throw Error("Invalid workflow key inputs");
  }
  return "phase18:" + digest.slice(0, 32) + ":" + nodeId;
}

export function compileWorkflow(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !["id", "nodes"].includes(k)) ||
      !NAME.test(input.id || "") || !Array.isArray(input.nodes) ||
      input.nodes.length < 1 || input.nodes.length > MAX_WORKFLOW_NODES) {
    throw Error("Workflow requires an ID and 1–16 bounded nodes");
  }
  const definitions = input.nodes.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        Object.keys(row).some(k => !["id","type","dependsOn","cost","input","binding"].includes(k)) ||
        !NODE.test(row.id || "") || !types.has(row.type) ||
        (row.input === undefined) === (row.binding === undefined)) {
      throw Error("Workflow node must use one allowlisted input or binding");
    }
    const deps = row.dependsOn ?? [];
    if (!Array.isArray(deps) || new Set(deps).size !== deps.length ||
        deps.some(d => !NODE.test(d || ""))) throw Error("Invalid workflow dependencies");
    let binding = null;
    let input = null;
    if (row.binding !== undefined) {
      const b = row.binding;
      if (row.type !== "numeric_profile" || !b ||
          typeof b !== "object" || Array.isArray(b) ||
          Object.keys(b).some(k => !["source","fields"].includes(k)) ||
          !NODE.test(b.source || "") || !deps.includes(b.source) ||
          !Array.isArray(b.fields) || b.fields.length < 2 ||
          b.fields.length > 6 || new Set(b.fields).size !== b.fields.length ||
          b.fields.some(f => typeof f !== "string")) {
        throw Error("Workflow result binding must target a numeric node and explicit dependency");
      }
      binding = { source: b.source, fields: [...b.fields] };
    } else {
      const payload = row.input;
      if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
          own(payload, "type")) throw Error("Workflow literal payload invalid");
      const spec = validateWork({ type: row.type, ...payload });
      const { type: ignored, ...rest } = spec;
      input = rest;
    }
    const cost = row.cost ?? 1;
    return { id: row.id, type: row.type, dependsOn: [...deps].sort(),
      cost, input, binding };
  }).sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(definitions.map(d => [d.id, d]));
  if (byId.size !== definitions.length) throw Error("Duplicate workflow node");
  for (const d of definitions) {
    if (d.binding) {
      const upstream = byId.get(d.binding.source);
      if (!upstream) throw Error("Unknown binding source");
      const allow = upstream.type === "numeric_profile" ? NUMERIC : TEXT;
      if (d.binding.fields.some(field => !allow.includes(field))) {
        throw Error("Binding requests unavailable result fields");
      }
    }
  }
  const compiled = compilePlan({ id: input.id, nodes: definitions.map(d => ({
    id: d.id, type: d.type, dependsOn: d.dependsOn, cost: d.cost,
    retries: 0, input: d.input ?? { samples: [0, 0] },
  })) }, { maxCost: 128, maxParallel: MAX_WORKFLOW_BATCH });
  verifyCompiledPlan(compiled);
  const digest = sha({ id: input.id, compiledDigest: compiled.digest, definitions });
  return { schema: 1, id: input.id, definitions, compiled, digest };
}

function deriveSpec(workflow, node, jobs) {
  if (node.binding === null) return validateWork({ type: node.type, ...node.input });
  const sourceKey = workflow.launched[node.binding.source];
  const sourceJob = sourceKey && jobs.get(sourceKey);
  if (!sourceJob || sourceJob.state !== "done") {
    throw Error("Bound predecessor has no verified completion");
  }
  // The coordinator re-verifies the exact deterministic work result before
  // extracting numeric fields. Worker-supplied result JSON is never trusted.
  const result = verifyResult(sourceJob.spec, sourceJob.result);
  const samples = node.binding.fields.map(field =>
    sample(result[field], "Bound field " + field));
  return validateWork({ type: "numeric_profile", samples });
}

export function validateWorkflowLedger(state) {
  const workflows = state.phase18Workflows ?? [];
  if (!Array.isArray(workflows) || workflows.length > MAX_WORKFLOWS ||
      (state.phase18WorkflowsRequired === true && !Array.isArray(state.phase18Workflows))) {
    throw Error("Phase 18 workflow ledger missing or exceeds capacity");
  }
  const ids = new Set();
  const jobs = allJobs(state);
  for (const row of workflows) {
    if (!row || row.schema !== 1 || typeof row.id !== "string" ||
        ids.has(row.id) || !time(row.stagedAt) || !time(row.updatedAt) ||
        row.updatedAt < row.stagedAt ||
        !Number.isSafeInteger(row.ticks) || row.ticks < 0 ||
        !row.launched || typeof row.launched !== "object" ||
        Array.isArray(row.launched)) throw Error("Phase 18 workflow metadata invalid");
    ids.add(row.id);
    let fresh;
    try {
      fresh = compileWorkflow({ id: row.id, nodes: row.definitions.map(node => ({
        id: node.id, type: node.type, dependsOn: node.dependsOn,
        cost: node.cost, ...(node.binding ? {binding: node.binding} : {input: node.input}),
      })) });
      verifyCompiledPlan(row.compiled);
    } catch { throw Error("Phase 18 workflow definition invalid"); }
    if (fresh.digest !== row.digest ||
        JSON.stringify(fresh.definitions) !== JSON.stringify(row.definitions) ||
        JSON.stringify(fresh.compiled) !== JSON.stringify(row.compiled) ||
        Object.keys(row.launched).length > fresh.definitions.length) {
      throw Error("Phase 18 workflow digest mismatch");
    }
    const nodes = new Map(fresh.definitions.map(d => [d.id, d]));
    for (const [id, key] of Object.entries(row.launched)) {
      if (!nodes.has(id) || key !== workflowJobKey(row.digest, id)) {
        throw Error("Phase 18 workflow job binding invalid");
      }
      const job = jobs.get(key);
      if (!job) throw Error("Phase 18 dispatched job missing");
      const spec = deriveSpec(row, nodes.get(id), jobs);
      if (job.specFingerprint !== workFingerprint(spec)) {
        throw Error("Phase 18 source-derived job content mismatch");
      }
    }
  }
  return workflows;
}

export function workflowById(state, id) {
  const flows = validateWorkflowLedger(state);
  if (!NAME.test(id || "")) throw Error("Invalid Phase 18 workflow ID");
  const flow = flows.find(row => row.id === id);
  if (!flow) throw Error("Unknown Phase 18 workflow");
  return flow;
}

export function workflowView(state, id, now) {
  if (!time(now)) throw Error("Invalid workflow inspection clock");
  const flow = workflowById(state, id);
  const jobs = allJobs(state);
  const byId = new Map(flow.definitions.map(d => [d.id, d]));
  const memo = new Map();
  const statusOf = nodeId => {
    if (memo.has(nodeId)) return memo.get(nodeId);
    const key = flow.launched[nodeId];
    const job = key && jobs.get(key);
    let status;
    if (job) status = job.state;
    else {
      const dependencies = byId.get(nodeId).dependsOn.map(statusOf);
      status = dependencies.some(s => ["cancelled", "dead", "blocked"].includes(s)) ?
        "blocked" : dependencies.every(s => s === "done") ? "ready" : "waiting";
    }
    memo.set(nodeId, status);
    return status;
  };
  const nodes = flow.definitions.map(d => ({
    id: d.id, type: d.type, bindingSource: d.binding?.source ?? null,
    dependsOn: d.dependsOn, state: statusOf(d.id),
    jobId: flow.launched[d.id] ? jobs.get(flow.launched[d.id])?.id : null,
  }));
  const counts = {};
  for (const n of nodes) counts[n.state] = (counts[n.state] ?? 0) + 1;
  return { schema: 1, id: flow.id, digest: flow.digest, ticks: flow.ticks,
    stagedAt: flow.stagedAt, at: now, readOnly: true, unattended: false,
    sourceValidation: "deterministic-result-recompute", nodes, counts };
}

export function eligibleWorkflowJobs(state, id, limit = MAX_WORKFLOW_BATCH) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_WORKFLOW_BATCH) {
    throw Error("Workflow step limit must be 1–4");
  }
  const flow = workflowById(state, id);
  const jobs = allJobs(state);
  const nodes = new Map(flow.definitions.map(d => [d.id, d]));
  const selected = flow.compiled.order.filter(nodeId => {
    if (own(flow.launched, nodeId)) return false;
    const node = nodes.get(nodeId);
    return node.dependsOn.every(dep => {
      const key = flow.launched[dep];
      return key && jobs.get(key)?.state === "done";
    });
  }).slice(0, limit);
  return selected.map(nodeId => {
    const node = nodes.get(nodeId);
    const spec = deriveSpec(flow, node, jobs);
    return { nodeId, spec, key: workflowJobKey(flow.digest, nodeId),
      fingerprint: workFingerprint(spec) };
  });
}
