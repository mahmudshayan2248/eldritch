// Phase 26: deterministic, read-only worker selection. No network or execution side effects.
const bounded = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const id = (value) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);

export function evaluatePlacement(job, workers, { now = Date.now(), maxTelemetryAgeMs = 30_000 } = {}) {
  if (!job || !id(job.id) || !Array.isArray(workers) || !finite(now) ||
      !finite(maxTelemetryAgeMs) || maxTelemetryAgeMs <= 0 ||
      !Array.isArray(job.requiredCapabilities) ||
      !job.requiredCapabilities.every(id) ||
      !finite(job.priority) || job.priority < 0 || job.priority > 100) {
    return { status: "invalid", selected: null, candidates: [], reason: "invalid_input" };
  }
  const unique = new Set();
  const candidates = [];
  for (const worker of workers) {
    if (!worker || !id(worker.id) || unique.has(worker.id)) continue;
    unique.add(worker.id);
    if (worker.approved !== true || worker.interlock !== "run" ||
        worker.connected !== true || worker.leaseValid !== true ||
        !finite(worker.observedAt) || worker.observedAt > now ||
        now - worker.observedAt > maxTelemetryAgeMs ||
        !finite(worker.load) || worker.load < 0 || worker.load > 1 ||
        !finite(worker.queueDepth) || worker.queueDepth < 0 ||
        !Number.isSafeInteger(worker.queueDepth) ||
        !Array.isArray(worker.capabilities) || !worker.capabilities.every(id) ||
        !job.requiredCapabilities.every(cap => worker.capabilities.includes(cap))) continue;
    const score = Math.round((100 - worker.load * 70 - bounded(worker.queueDepth, 0, 100) * 0.3) * 100) / 100;
    candidates.push({ workerId: worker.id, score, observedAt: worker.observedAt });
  }
  candidates.sort((a, b) => b.score - a.score || a.workerId.localeCompare(b.workerId, "en"));
  const selected = candidates[0]?.workerId ?? null;
  return { status: selected ? "proposed" : "blocked", selected, candidates,
    reason: selected ? "eligible_worker" : "no_eligible_worker",
    jobId: job.id, priority: job.priority, requiresApproval: true };
}

// Advisory only. The existing mesh coordinator must independently enforce authorization,
// fencing, idempotency and job claiming before any real assignment.
