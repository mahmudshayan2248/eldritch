// Phase 19: opt-in workflow policy and tamper-evident checkpoints.
// Pure helpers; the existing coordinator owns all exclusive atomic writes.
import { createHash } from "node:crypto";
import { workflowById, workflowView, eligibleWorkflowJobs } from "./phase18-result-workflow.mjs";
import { verifyResult } from "./mesh-work.mjs";

export const WORKFLOW_POLICY_ACK = "CONFIGURE_VERIFIED_WORKFLOW_POLICY";
export const WORKFLOW_CHECKPOINT_ACK = "CHECKPOINT_VERIFIED_WORKFLOW";
export const MAX_WORKFLOW_CHECKPOINTS = 64;
export const MAX_WORKFLOW_INTERVAL = 3_600_000;
const HEX = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9-]{2,47}$/;
const sha = input => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const validTime = n => Number.isSafeInteger(n) && n >= 0;
const bounded = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high;
const zero = "0".repeat(64);

export function validateWorkflowPolicy(row) {
  if (row.policy === undefined) return null; // Phase 18 legacy workflow
  const p = row.policy;
  if (!p || typeof p !== "object" || Array.isArray(p) ||
      Object.keys(p).sort().join(",") !==
        "configuredAt,lastDispatchAt,maxJobs,minIntervalMs" ||
      !validTime(p.configuredAt) ||
      !bounded(p.maxJobs, 1, 16) ||
      !bounded(p.minIntervalMs, 0, MAX_WORKFLOW_INTERVAL) ||
      (p.lastDispatchAt !== null && !validTime(p.lastDispatchAt)) ||
      (p.lastDispatchAt !== null && p.lastDispatchAt > row.updatedAt) ||
      Object.keys(row.launched).length > p.maxJobs) {
    throw Error("Phase 19 workflow policy invalid");
  }
  return p;
}

export function enforceWorkflowPolicy(flow, now, requested) {
  const policy = validateWorkflowPolicy(flow);
  if (!validTime(now) || !bounded(requested, 1, 4)) {
    throw Error("Invalid workflow policy evaluation");
  }
  if (!policy) return { allowed: requested, reason: null, policy: null };
  if (policy.lastDispatchAt !== null && now < policy.lastDispatchAt) {
    throw Error("Workflow policy clock moved backwards");
  }
  const remaining = policy.maxJobs - Object.keys(flow.launched).length;
  if (remaining <= 0) {
    return { allowed: 0, reason: "policy-total-budget-exhausted", policy };
  }
  if (policy.lastDispatchAt !== null &&
      now - policy.lastDispatchAt < policy.minIntervalMs) {
    return { allowed: 0, reason: "policy-cooldown", policy };
  }
  return { allowed: Math.min(requested, remaining), reason: null, policy };
}

function jobMap(state) {
  return new Map([...state.jobs,
    ...(state.jobArchives ?? []).flatMap(archive => archive.jobs)].map(job => [job.key, job]));
}

export function buildWorkflowCheckpoint(state, id, now) {
  if (!validTime(now)) throw Error("Invalid workflow checkpoint time");
  const flow = workflowById(state, id);
  const view = workflowView(state, id, now);
  const jobs = jobMap(state);
  const nodes = view.nodes.map(node => {
    const key = flow.launched[node.id] ?? null;
    const job = key ? jobs.get(key) : null;
    let resultHash = null;
    if (job?.state === "done") {
      // A forged persisted worker result must not enter a checkpoint.
      resultHash = sha(verifyResult(job.spec, job.result));
    }
    return {
      id: node.id, state: node.state,
      jobId: job?.id ?? null, key,
      fence: job?.fence ?? null, resultHash,
    };
  });
  return {
    workflowId: id, digest: flow.digest,
    ticks: flow.ticks, nodeCount: nodes.length,
    launched: Object.keys(flow.launched).length,
    counts: view.counts, evidenceHash: sha(nodes),
  };
}

export function validateWorkflowCheckpoints(state) {
  const entries = state.phase19Checkpoints ?? [];
  if (!Array.isArray(entries) || entries.length > MAX_WORKFLOW_CHECKPOINTS ||
      (state.phase19CheckpointsRequired === true &&
        !Array.isArray(state.phase19Checkpoints))) {
    throw Error("Phase 19 checkpoint history missing or over capacity");
  }
  const proofs = new Set([...(state.auditArchives ?? []).flatMap(a => a.entries),
    ...state.audit].filter(event => event.action === "phase19-workflow-checkpoint")
    .map(event => event.details?.hash + ":" + event.details?.workflowId +
      ":" + event.at));
  let previous = zero;
  let priorAt = -1;
  const flows = new Map((state.phase18Workflows ?? []).map(flow => [flow.id, flow]));
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw Error("Phase 19 checkpoint malformed");
    }
    const { hash, ...body } = entry;
    const flow = flows.get(body.workflowId);
    if (body.number !== index + 1 ||
        !ID.test(body.workflowId || "") || !flow ||
        body.digest !== flow.digest ||
        !validTime(body.at) || body.at <= priorAt ||
        !validTime(body.ticks) || body.ticks > flow.ticks ||
        !bounded(body.nodeCount, 1, 16) ||
        body.nodeCount !== flow.definitions.length ||
        !bounded(body.launched, 0, body.nodeCount) ||
        body.launched > Object.keys(flow.launched).length ||
        !HEX.test(body.evidenceHash || "") ||
        body.previous !== previous ||
        !HEX.test(hash || "") || sha(body) !== hash ||
        !proofs.has(hash + ":" + body.workflowId + ":" + body.at)) {
      throw Error("Phase 19 checkpoint chain/audit integrity mismatch");
    }
    previous = hash;
    priorAt = body.at;
  }
  for (const flow of state.phase18Workflows ?? []) validateWorkflowPolicy(flow);
  return entries;
}

export function inspectWorkflowCheckpoints(state, id, limit = 12) {
  if (!bounded(limit, 1, 64)) throw Error("Checkpoint inspection limit must be 1–64");
  workflowById(state, id);
  const entries = validateWorkflowCheckpoints(state)
    .filter(entry => entry.workflowId === id);
  return { schema: 1, readOnly: true, verified: true,
    workflowId: id, count: entries.length,
    entries: entries.slice(-limit),
    latest: entries.at(-1) ?? null };
}

export function planWorkflowContinuation(state, id, now) {
  if (!validTime(now)) throw Error("Invalid continuation timestamp");
  const view = workflowView(state, id, now);
  const flow = workflowById(state, id);
  const history = inspectWorkflowCheckpoints(state, id, 1);
  const guard = enforceWorkflowPolicy(flow, now, 4);
  const attempted = guard.allowed ?
    eligibleWorkflowJobs(state, id, guard.allowed).map(item => item.nodeId) : [];
  const blocked = (view.counts.blocked ?? 0) +
    (view.counts.dead ?? 0) + (view.counts.cancelled ?? 0);
  const active = (view.counts.pending ?? 0) + (view.counts.leased ?? 0);
  const ready = attempted.length;
  const finished = (view.counts.done ?? 0) === flow.definitions.length;
  return {
    schema: 1, id, digest: flow.digest, at: now,
    readOnly: true, recoveredByReplay: true,
    checkpoint: history.latest ? {
      hash: history.latest.hash, at: history.latest.at,
      ticks: history.latest.ticks,
    } : null,
    policy: guard.policy ? {
      maxJobs: guard.policy.maxJobs,
      minIntervalMs: guard.policy.minIntervalMs,
      lastDispatchAt: guard.policy.lastDispatchAt,
      remainingBudget: Math.max(0, guard.policy.maxJobs -
        Object.keys(flow.launched).length),
    } : null,
    nextEligibleNodes: attempted,
    activeJobs: active,
    blockedNodes: blocked,
    complete: finished,
    nextAction: blocked ? "operator-review" :
      finished ? "complete" :
      ready ? "operator-step" :
      active ? "await-worker" :
      guard.reason ?? "await-dependencies",
    skipped: guard.reason,
    // Does not create jobs or automatically repair/restore a ledger.
    executionPerformed: false, automaticScheduler: false,
  };
}
