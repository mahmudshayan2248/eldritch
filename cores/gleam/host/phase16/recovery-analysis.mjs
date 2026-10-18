// Postmortem reconstruction from explicitly supplied immutable recovery evidence.
// A simulation, NOT the operational coordinator. Never sweeps, claims, or contacts workers.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";

export function normalizeLeaseRecord(raw) {
  object(raw, "lease record");
  const jobId = identifier(raw.jobId);
  const workerId = identifier(raw.workerId);
  const leaseId = identifier(raw.leaseId);
  const fence = integer(raw.fence, 1, 1_000_000);
  const issuedAt = integer(raw.issuedAt, 0, Number.MAX_SAFE_INTEGER);
  const expiresAt = integer(raw.expiresAt, issuedAt + 1,
    Number.MAX_SAFE_INTEGER);
  const status = raw.status ?? "active";
  assert(["active", "completed", "expired", "revoked"].includes(status),
    "E_RECOVERY_LEASE", "Unsupported lease state");
  return { jobId, workerId, leaseId, fence, issuedAt,
    expiresAt, status };
}
export function normalizeRecoveryEvent(raw) {
  object(raw, "recovery event");
  const id = identifier(raw.id);
  const at = integer(raw.at, 0, Number.MAX_SAFE_INTEGER);
  const kind = raw.kind;
  assert(["claim", "renew", "complete", "expire", "revoke",
    "retry", "pause", "resume", "emergency"].includes(kind),
  "E_RECOVERY_EVENT", "Invalid recovery event");
  const jobId = raw.jobId === undefined || raw.jobId === null ?
    null : identifier(raw.jobId);
  const workerId = raw.workerId === undefined || raw.workerId === null ?
    null : identifier(raw.workerId);
  const fence = raw.fence === undefined || raw.fence === null ?
    null : integer(raw.fence, 1, 1_000_000);
  const resultHash = raw.resultHash === undefined || raw.resultHash === null ?
    null : text(raw.resultHash, 128);
  if (resultHash !== null) {
    assert(/^[a-f0-9]{64}$/.test(resultHash), "E_RECOVERY_HASH",
      "Result hash must be SHA-256");
  }
  if (["claim", "renew", "complete", "expire", "revoke", "retry"]
    .includes(kind)) {
    assert(jobId !== null, "E_RECOVERY_JOB",
      "Job event missing job identifier");
  }
  if (["claim", "renew", "complete"].includes(kind)) {
    assert(workerId !== null && fence !== null, "E_RECOVERY_FENCE",
      "Fenced event requires owner and fence");
  }
  return { id, at, kind, jobId, workerId, fence, resultHash };
}
export function normalizeRecoveryTimeline(raw) {
  const events = boundedArray(raw, 2048).map(normalizeRecoveryEvent);
  const ids = new Set();
  let at = -1;
  for (const event of events) {
    assert(!ids.has(event.id), "E_RECOVERY_EVENT_DUP",
      "Repeated recovery event id");
    ids.add(event.id);
    assert(event.at >= at, "E_RECOVERY_ORDER",
      "Recovery evidence clock regressed");
    at = event.at;
  }
  return events;
}
export function reconstructRecovery(raw) {
  const events = normalizeRecoveryTimeline(raw);
  const jobs = new Map();
  const findings = [];
  let mode = "running";
  const safetyTimeline = [];
  for (const event of events) {
    if (["pause", "resume", "emergency"].includes(event.kind)) {
      mode = event.kind === "pause" ? "paused" :
        event.kind === "resume" ? "running" : "emergency";
      safetyTimeline.push({ at: event.at, mode });
      continue;
    }
    if (!jobs.has(event.jobId)) {
      jobs.set(event.jobId, { id: event.jobId,
        state: "pending", owner: null, fence: 0,
        completedCount: 0, resultHash: null,
        history: [] });
    }
    const job = jobs.get(event.jobId);
    const attempted = { kind: event.kind,
      at: event.at, owner: event.workerId,
      fence: event.fence };
    const isClaim = event.kind === "claim";
    const isRenew = event.kind === "renew";
    const isComplete = event.kind === "complete";
    const isRelease = ["expire", "revoke", "retry"].includes(event.kind);
    const activeFence = job.state === "leased" &&
      event.fence === job.fence && event.workerId === job.owner;
    if ((isClaim || isRenew || isComplete) && mode !== "running") {
      findings.push({ code: "action-while-stopped",
        eventId: event.id, jobId: job.id });
      continue;
    }
    if (isClaim) {
      if (job.state !== "pending" || event.fence <= job.fence) {
        findings.push({ code: "invalid-claim",
          eventId: event.id, jobId: job.id });
        continue;
      }
      job.state = "leased";
      job.owner = event.workerId;
      job.fence = event.fence;
    }
    if (isRenew && !activeFence) {
      findings.push({ code: "stale-renewal", eventId: event.id,
        jobId: job.id });
      continue;
    }
    if (isComplete) {
      if (job.state === "done" &&
        event.fence === job.fence &&
        event.resultHash === job.resultHash) {
        job.history.push({ ...attempted, duplicate: true });
        continue;
      }
      if (!activeFence) {
        findings.push({ code: "stale-completion",
          eventId: event.id, jobId: job.id });
        continue;
      }
      job.state = "done";
      job.resultHash = event.resultHash;
      job.completedCount++;
      job.owner = null;
    }
    if (isRelease) {
      if (job.state !== "leased") {
        findings.push({ code: "release-not-leased",
          eventId: event.id, jobId: job.id });
        continue;
      }
      if (event.fence !== null && event.fence !== job.fence) {
        findings.push({ code: "stale-release",
          eventId: event.id, jobId: job.id });
        continue;
      }
      job.state = "pending";
      job.owner = null;
    }
    job.history.push(attempted);
  }
  return {
    events: events.length,
    mode,
    jobs: [...jobs.values()].sort((a, b) => a.id.localeCompare(b.id)),
    safetyTimeline,
    findings,
    safe: !findings.length,
    readOnly: true,
    resubmissions: 0,
    fingerprint: digest(events),
  };
}
export function fenceInvariants(raw) {
  const result = reconstructRecovery(raw);
  const failures = result.findings.filter(item =>
    ["invalid-claim", "stale-completion", "stale-renewal",
      "stale-release"].includes(item.code));
  const doubleCredits = result.jobs.filter(job =>
    job.completedCount > 1).map(job => job.id);
  return {
    valid: failures.length === 0 && doubleCredits.length === 0,
    failures, doubleCredits,
    checkedJobs: result.jobs.length,
    ownerScope: "local-evidence-only",
  };
}
export function recoveryWindows(raw, thresholdMs = 60_000) {
  const events = normalizeRecoveryTimeline(raw);
  const threshold = integer(thresholdMs, 1, 86_400_000);
  const pauses = [];
  let open = null;
  for (const event of events) {
    if ((event.kind === "pause" || event.kind === "emergency") &&
      open === null) open = event.at;
    if (event.kind === "resume" && open !== null) {
      pauses.push({ start: open, end: event.at,
        durationMs: event.at - open });
      open = null;
    }
  }
  return {
    windows: pauses,
    openPauseAt: open,
    totalStoppedMs: pauses.reduce((sum, item) =>
      sum + item.durationMs, 0),
    overThreshold: pauses.filter(item =>
      item.durationMs > threshold).length,
    physicalOutageEvidence: false,
  };
}
export function recoveryIncidents(raw) {
  const events = normalizeRecoveryTimeline(raw);
  const grouped = new Map();
  for (const event of events) {
    if (event.jobId === null) continue;
    if (!grouped.has(event.jobId)) grouped.set(event.jobId, []);
    grouped.get(event.jobId).push(event);
  }
  return [...grouped].sort(([a], [b]) => a.localeCompare(b))
    .map(([jobId, rows]) => ({
      jobId,
      events: rows.length,
      workers: [...new Set(rows.map(item =>
        item.workerId).filter(Boolean))].sort(),
      fences: [...new Set(rows.map(item =>
        item.fence).filter(Boolean))].sort((a, b) => a - b),
      first: rows[0].at,
      last: rows.at(-1).at,
      completions: rows.filter(item => item.kind === "complete").length,
      releases: rows.filter(item => ["expire", "revoke", "retry"]
        .includes(item.kind)).length,
    }));
}
export function recoverySummary(raw) {
  const events = normalizeRecoveryTimeline(raw);
  const replay = reconstructRecovery(events);
  const counts = new Map();
  for (const row of events) {
    counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  }
  return {
    events: events.length,
    kinds: Object.fromEntries([...counts].sort(([a], [b]) =>
      a.localeCompare(b))),
    jobs: replay.jobs.length,
    done: replay.jobs.filter(job => job.state === "done").length,
    pending: replay.jobs.filter(job => job.state === "pending").length,
    leased: replay.jobs.filter(job => job.state === "leased").length,
    findings: replay.findings.length,
    fingerprint: replay.fingerprint,
  };
}
export function compareRecoveryTraces(first, second) {
  const a = normalizeRecoveryTimeline(first);
  const b = normalizeRecoveryTimeline(second);
  const limit = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < limit && digest(a[prefix]) === digest(b[prefix])) prefix++;
  return {
    commonEvents: prefix,
    identical: a.length === b.length && prefix === a.length,
    divergedAt: prefix < limit ? prefix : null,
    firstHash: digest(a), secondHash: digest(b),
  };
}
export function recoveryAuditPreview(raw, expected) {
  const result = reconstructRecovery(raw);
  const constraints = object(expected);
  const findings = [...result.findings];
  if (constraints.requireRunning && result.mode !== "running") {
    findings.push({ code: "coordinator-stopped" });
  }
  if (constraints.maximumInFlight !== undefined) {
    const limit = integer(constraints.maximumInFlight, 0, 1024);
    const active = result.jobs.filter(job => job.state === "leased").length;
    if (active > limit) findings.push({ code: "excessive-in-flight" });
  }
  if (constraints.requireNoStaleReceipts && result.findings.some(row =>
    row.code === "stale-completion")) {
    findings.push({ code: "stale-receipt-reconciliation-required" });
  }
  return {
    compliant: findings.length === 0, findings,
    jobs: result.jobs.length, events: result.events,
    operatorFollowupRequired: findings.length > 0,
    automaticallyFixed: false,
  };
}
