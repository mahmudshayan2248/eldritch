// Phase 17: deterministic, allowlisted bridge from Phase 16 DAGs to mesh jobs.
// Pure helpers. The coordinator provides the exclusive atomic ledger lock.
// No files, networks, secrets, schedulers, models, or arbitrary programs here.
import { compilePlan, verifyCompiledPlan } from "./phase16-single-file.mjs";
import { validateWork, workFingerprint } from "./mesh-work.mjs";

export const MAX_TASK_PLANS = 8;
export const MAX_TASK_NODES = 32;
export const MAX_TASK_DISPATCH = 8;
export const STAGE_ACK = "STAGE_APPROVED_MESH_PLAN";
export const DISPATCH_ACK = "DISPATCH_APPROVED_MESH_PLAN";
const HEX = /^[0-9a-f]{64}$/;
const ID = /^[a-z][a-z0-9-]{2,47}$/;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const goodTime = value => Number.isSafeInteger(value) && value >= 0;
const terminal = new Set(["done", "dead", "cancelled"]);
const MESH_TYPES = new Set(["numeric_profile", "text_analysis"]);

function assertTime(now) {
  if (!goodTime(now)) throw Error("Invalid Phase 17 clock");
}

export function taskKey(plan, nodeId) {
  if (!HEX.test(plan) || typeof nodeId !== "string" ||
      !/^[a-z][a-z0-9_-]{1,63}$/.test(nodeId)) {
    throw Error("Invalid Phase 17 task idempotency key inputs");
  }
  return "phase17:" + plan.slice(0, 32) + ":" + nodeId;
}

export function prepareTaskPlan(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !ID.test(input.id || "") || !Array.isArray(input.nodes) ||
      input.nodes.length < 1 || input.nodes.length > MAX_TASK_NODES ||
      Object.keys(input).some(k => !["id", "nodes"].includes(k))) {
    throw Error("Phase 17 plan must contain id and 1–32 allowlisted nodes");
  }
  for (const node of input.nodes) {
    if (!node || typeof node !== "object" || Array.isArray(node) ||
        Object.keys(node).some(k => !["id","type","dependsOn","cost","retries","input"].includes(k)) ||
        !MESH_TYPES.has(node.type)) {
      throw Error("Phase 17 allows only numeric_profile and text_analysis jobs");
    }
    if (node.retries !== undefined && node.retries !== 0) {
      throw Error("Phase 17 delegates bounded retries to the mesh ledger, not DAG replay");
    }
    const payload = node.input;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw Error("Phase 17 nodes need explicit bounded work input");
    }
    validateWork({ type: node.type, ...payload });
    if (own(payload, "type")) {
      throw Error("Work type must be chosen by the plan, not its input");
    }
  }
  const compiled = compilePlan(input, { maxCost: 256, maxParallel: 8 });
  verifyCompiledPlan(compiled);
  // Redo validation against the canonical compiled inputs. Any lost fields or
  // changing JSON interpretation between compilation and dispatch fail closed.
  for (const node of compiled.nodes) {
    validateWork({ type: node.type, ...node.input });
  }
  return compiled;
}

export function assertTaskPlans(state) {
  const plans = state.phase17Plans ?? [];
  if (!Array.isArray(plans) || plans.length > MAX_TASK_PLANS ||
      (state.phase17PlansRequired === true && !Array.isArray(state.phase17Plans))) {
    throw Error("Phase 17 plan ledger missing or invalid");
  }
  const seen = new Set();
  const jobs = [...state.jobs, ...(state.jobArchives ?? []).flatMap(a => a.jobs)];
  const allJobs = new Map(jobs.map(j => [j.key, j]));
  for (const plan of plans) {
    if (!plan || typeof plan !== "object" || Array.isArray(plan) ||
        plan.schema !== 1 || !ID.test(plan.id || "") ||
        seen.has(plan.id) || !goodTime(plan.stagedAt) ||
        !goodTime(plan.updatedAt) || plan.updatedAt < plan.stagedAt ||
        !Number.isSafeInteger(plan.ticks) || plan.ticks < 0 ||
        !plan.compiled || !HEX.test(plan.digest || "") ||
        !plan.launched || typeof plan.launched !== "object" ||
        Array.isArray(plan.launched)) {
      throw Error("Phase 17 plan integrity mismatch");
    }
    seen.add(plan.id);
    let fresh;
    try {
      fresh = prepareTaskPlan({ id: plan.id, nodes: plan.compiled.nodes });
      verifyCompiledPlan(plan.compiled);
    } catch {
      throw Error("Phase 17 staged plan content invalid");
    }
    if (fresh.digest !== plan.digest || plan.compiled.digest !== plan.digest ||
        JSON.stringify(fresh) !== JSON.stringify(plan.compiled) ||
        Object.keys(plan.launched).length > fresh.nodes.length) {
      throw Error("Phase 17 staged plan digest mismatch");
    }
    const nodes = new Map(fresh.nodes.map(n => [n.id, n]));
    for (const [nodeId, key] of Object.entries(plan.launched)) {
      if (!nodes.has(nodeId) || key !== taskKey(plan.digest, nodeId)) {
        throw Error("Phase 17 launched node key invalid");
      }
      const record = allJobs.get(key);
      const node = nodes.get(nodeId);
      if (!record ||
          record.specFingerprint !== workFingerprint({
            type: node.type, ...node.input,
          })) {
        throw Error("Phase 17 launched node missing or mismatched in ledger");
      }
    }
  }
  return plans;
}

export function findTaskPlan(state, id) {
  const plans = assertTaskPlans(state);
  if (typeof id !== "string" || !ID.test(id)) throw Error("Invalid Phase 17 plan ID");
  const plan = plans.find(row => row.id === id);
  if (!plan) throw Error("Unknown Phase 17 plan");
  return plan;
}

export function taskPlanProjection(state, id, now = Date.now()) {
  assertTime(now);
  const plan = findTaskPlan(state, id);
  const jobs = new Map([...state.jobs,
    ...(state.jobArchives ?? []).flatMap(a => a.jobs)].map(j => [j.key, j]));
  const outcome = {};
  const nodes = plan.compiled.nodes.map(node => {
    const key = plan.launched[node.id] ?? null;
    const job = key === null ? null : jobs.get(key);
    const deps = node.dependsOn.map(dep => outcome[dep] ??
      (plan.launched[dep] ? jobs.get(plan.launched[dep])?.state : null));
    // Independent of sorted compilation order: dependency lookup always comes
    // from the durable work ledger, not a forward loop's partial cache.
    const dependencyStates = node.dependsOn.map(dep =>
      plan.launched[dep] ? jobs.get(plan.launched[dep])?.state : "not-dispatched");
    const blocked = dependencyStates.some(status =>
      status === "dead" || status === "cancelled" || status === "blocked");
    const status = job ? job.state : blocked ? "blocked" :
      dependencyStates.every(status => status === "done") ? "ready" : "waiting";
    outcome[node.id] = status;
    return {
      id: node.id, type: node.type, dependsOn: node.dependsOn,
      cost: node.cost, state: status, key,
      jobId: job?.id ?? null, attempts: job?.attempts ?? 0,
    };
  });
  const counts = {};
  for (const node of nodes) counts[node.state] = (counts[node.state] ?? 0) + 1;
  return { schema: 1, id: plan.id, digest: plan.digest,
    stagedAt: plan.stagedAt, updatedAt: plan.updatedAt, ticks: plan.ticks,
    at: now, readOnly: true, operatorControlled: true,
    noBackgroundScheduler: true, counts, nodes };
}

export function eligibleTaskNodes(state, id, limit = MAX_TASK_DISPATCH) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TASK_DISPATCH) {
    throw Error("Phase 17 dispatch limit must be 1–8");
  }
  const plan = findTaskPlan(state, id);
  const jobs = new Map([...state.jobs,
    ...(state.jobArchives ?? []).flatMap(a => a.jobs)].map(j => [j.key, j]));
  return plan.compiled.order.filter(id => {
    if (own(plan.launched, id)) return false;
    const node = plan.compiled.nodes.find(n => n.id === id);
    return node.dependsOn.every(dep => {
      const prior = plan.launched[dep];
      return prior && jobs.get(prior)?.state === "done";
    });
  }).slice(0, limit).map(id =>
    plan.compiled.nodes.find(node => node.id === id));
}
