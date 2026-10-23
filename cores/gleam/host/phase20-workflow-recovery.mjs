// Phase 20: pure, scoped workflow failure diagnostics and recovery receipts.
// No I/O, shell, network, credential access, worker assignments or timers.
import { createHash } from "node:crypto";
import { workflowById, workflowView } from "./phase18-result-workflow.mjs";
import { inspectWorkflowCheckpoints } from "./phase19-workflow-checkpoints.mjs";

export const WORKFLOW_RECOVERY_ACK = "RECOVER_EXPIRED_WORKFLOW_LEASES";
export const MAX_WORKFLOW_RECOVERY_BATCH = 4;
export const MAX_WORKFLOW_RECOVERY_RECEIPTS = 64;
const ZERO = "0".repeat(64);
const HEX = /^[a-f0-9]{64}$/;
const SHA = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const bounded = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const clock = at => {
  if (!bounded(at, 0, Number.MAX_SAFE_INTEGER)) throw Error("Invalid workflow recovery clock");
};
const allJobs = state => new Map([...state.jobs,
  ...(state.jobArchives ?? []).flatMap(archive => archive.jobs)].map(job => [job.key, job]));

export function expiredWorkflowCandidates(state, id, now, limit = MAX_WORKFLOW_RECOVERY_BATCH) {
  clock(now);
  if (!bounded(limit, 1, MAX_WORKFLOW_RECOVERY_BATCH)) {
    throw Error("Workflow recovery batch must be 1–4");
  }
  const flow = workflowById(state, id);
  const jobs = allJobs(state);
  return Object.entries(flow.launched).map(([nodeId, key]) =>
    ({ nodeId, job: jobs.get(key) })).filter(({job}) =>
    job?.state === "leased" && job.lease &&
    Number.isSafeInteger(job.lease.expiresAt) && job.lease.expiresAt <= now &&
    state.jobs.includes(job))
    .sort((a, b) => a.job.lease.expiresAt - b.job.lease.expiresAt ||
      a.job.id.localeCompare(b.job.id)).slice(0, limit);
}

export function workflowFailureDiagnostics(state, id, now) {
  clock(now);
  const flow = workflowById(state, id);
  const view = workflowView(state, id, now);
  const checkpoint = inspectWorkflowCheckpoints(state, id, 1).latest;
  const jobs = allJobs(state);
  const nodes = view.nodes.map(row => {
    const key = flow.launched[row.id];
    const job = key ? jobs.get(key) : null;
    const expired = job?.state === "leased" && job.lease?.expiresAt <= now;
    const retryPending = job?.state === "pending" && job.attempts > 0;
    let condition = "healthy";
    if (row.state === "dead") condition = "dead-letter-operator-review";
    else if (row.state === "cancelled") condition = "cancelled-operator-review";
    else if (row.state === "blocked") condition = "blocked-by-dependency";
    else if (expired) condition = "expired-lease-recoverable";
    else if (job?.state === "leased") condition = "active-worker-lease";
    else if (retryPending && job.readyAt > now) condition = "retry-backoff";
    else if (retryPending) condition = "retry-ready";
    else if (row.state === "waiting") condition = "await-dependency";
    else if (row.state === "ready") condition = "await-operator-dispatch";
    else if (row.state === "pending") condition = "queued-for-worker";
    else if (row.state === "done") condition = "completed";
    return {
      id: row.id, state: row.state, condition,
      jobId: job?.id ?? null, attempts: job?.attempts ?? 0,
      fence: job?.fence ?? null,
      expiresAt: job?.state === "leased" ? job.lease?.expiresAt : null,
      readyAt: job?.state === "pending" ? job.readyAt : null,
      retryBudgetRemaining: job ? Math.max(0, 3 - job.attempts) : null,
      lastError: job?.lastError ? String(job.lastError).slice(0, 120) : null,
    };
  });
  const recoverable = expiredWorkflowCandidates(state, id, now).map(x => x.nodeId);
  const needsReview = nodes.filter(x =>
    ["dead", "cancelled", "blocked"].includes(x.state)).map(x => x.id);
  return {
    schema: 1, id, digest: flow.digest, at: now,
    checkpoint: checkpoint ? { hash: checkpoint.hash, at: checkpoint.at,
      ticks: checkpoint.ticks, behindLatestDispatch: checkpoint.ticks < flow.ticks } : null,
    recovery: {
      permittedAction: "manual-expired-lease-fencing-only",
      candidates: recoverable, batchLimit: MAX_WORKFLOW_RECOVERY_BATCH,
      explicitAcknowledgementRequired: true, automaticFailover: false,
    },
    requiresOperatorReview: needsReview,
    nodes, counts: view.counts, readOnly: true, executionPerformed: false,
  };
}

export function newWorkflowRecoveryReceipt(state, id, now, details) {
  clock(now);
  const flow = workflowById(state, id);
  const receipts = state.phase20RecoveryReceipts ?? [];
  if (receipts.length >= MAX_WORKFLOW_RECOVERY_RECEIPTS) {
    throw Error("Workflow recovery receipt capacity exhausted");
  }
  if (receipts.length && now <= receipts.at(-1).at) {
    throw Error("Workflow recovery receipt clock must increase");
  }
  if (!Array.isArray(details) || !bounded(details.length, 1, 4) ||
      details.some(row => !row || typeof row !== "object" ||
        !Number.isSafeInteger(row.oldFence) ||
        !Number.isSafeInteger(row.newFence) ||
        row.newFence !== row.oldFence + 1 ||
        !["pending", "dead"].includes(row.state))) {
    throw Error("Invalid workflow recovery evidence");
  }
  const body = {
    number: receipts.length + 1, at: now,
    workflowId: id, workflowDigest: flow.digest,
    recovered: details.length,
    deadLettered: details.filter(x => x.state === "dead").length,
    jobs: details.map(x => ({
      id: x.id, nodeId: x.nodeId,
      oldFence: x.oldFence, newFence: x.newFence,
      state: x.state,
    })),
    previous: receipts.at(-1)?.hash ?? ZERO,
  };
  const receipt = { ...body, hash: SHA(body) };
  return receipt;
}

export function validateWorkflowRecoveryReceipts(state) {
  const receipts = state.phase20RecoveryReceipts ?? [];
  if (!Array.isArray(receipts) ||
      receipts.length > MAX_WORKFLOW_RECOVERY_RECEIPTS ||
      (state.phase20RecoveryReceiptsRequired === true &&
        !Array.isArray(state.phase20RecoveryReceipts))) {
    throw Error("Phase 20 recovery receipts missing or exceed capacity");
  }
  const jobs = new Map([...state.jobs,
    ...(state.jobArchives ?? []).flatMap(page => page.jobs)].map(job => [job.id, job]));
  const flows = new Map((state.phase18Workflows ?? []).map(row => [row.id, row]));
  const audit = [...(state.auditArchives ?? []).flatMap(page => page.entries), ...state.audit];
  const anchored = new Set(audit.filter(row => row.action === "phase20-workflow-recover")
    .map(row => row.details?.receiptHash + ":" + row.details?.id + ":" + row.at));
  let previous = ZERO;
  let lastAt = -1;
  for (const [index, receipt] of receipts.entries()) {
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
      throw Error("Phase 20 recovery receipt malformed");
    }
    const {hash, ...body} = receipt;
    const flow = flows.get(body.workflowId);
    if (body.number !== index + 1 || !flow ||
        body.workflowDigest !== flow.digest ||
        !bounded(body.at, 0, Number.MAX_SAFE_INTEGER) ||
        body.at <= lastAt ||
        !bounded(body.recovered, 1, MAX_WORKFLOW_RECOVERY_BATCH) ||
        !bounded(body.deadLettered, 0, body.recovered) ||
        !Array.isArray(body.jobs) || body.jobs.length !== body.recovered ||
        body.previous !== previous || !HEX.test(hash ?? "") ||
        SHA(body) !== hash ||
        !anchored.has(hash + ":" + body.workflowId + ":" + body.at)) {
      throw Error("Phase 20 recovery receipt chain/audit mismatch");
    }
    const seen = new Set();
    let deadCount = 0;
    for (const row of body.jobs) {
      const job = jobs.get(row?.id);
      const key = flow.launched[row?.nodeId];
      if (!job || !key || job.key !== key ||
          seen.has(row.id) || !bounded(row.oldFence, 1, Number.MAX_SAFE_INTEGER - 1) ||
          row.newFence !== row.oldFence + 1 || job.fence < row.newFence ||
          !["pending", "dead"].includes(row.state)) {
        throw Error("Phase 20 recovery receipt job proof mismatch");
      }
      seen.add(row.id);
      if (row.state === "dead") deadCount++;
    }
    if (deadCount !== body.deadLettered) {
      throw Error("Phase 20 recovery dead-letter count mismatch");
    }
    previous = hash;
    lastAt = body.at;
  }
  return receipts;
}

export function inspectWorkflowRecoveries(state, id, limit = 16) {
  if (!bounded(limit, 1, 64)) throw Error("Recovery history limit must be 1–64");
  workflowById(state, id);
  const entries = validateWorkflowRecoveryReceipts(state)
    .filter(x => x.workflowId === id);
  return {
    schema: 1, id, count: entries.length, verified: true, readOnly: true,
    entries: entries.slice(-limit), latest: entries.at(-1) ?? null,
  };
}
