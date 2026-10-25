// Phase 26: bounded, read-only view of existing coordinator capacity diagnostics.
const integer = n => Number.isSafeInteger(n) && n >= 0;
export function capacityView(report, now = Date.now()) {
  const unavailable = reason => ({ schema: 1, status: "unavailable", reason,
    readOnly: true, workers: [], jobs: [], automaticDispatch: false });
  if (!report || report.schema !== 1 || report.readOnly !== true ||
      !integer(now) || !integer(report.at) || report.at > now ||
      now - report.at > 90000 || !Array.isArray(report.workers) ||
      !report.readyQueue || !Array.isArray(report.readyQueue.jobs))
    return unavailable("invalid_or_stale_report");
  return {
    schema: 1, status: "available", at: report.at, readOnly: true,
    automaticDispatch: false, telemetryTrust: report.telemetryTrust,
    workers: report.workers.slice(0, 16).map(w => ({
      id: w.id, online: w.online === true, enabled: w.enabled === true,
      occupied: w.occupied === true, capacityStatus: w.capacityStatus,
      telemetryAgeMs: w.telemetryAgeMs, telemetrySource: w.telemetrySource,
      loadPerCoreMilli: w.loadPerCoreMilli, freeMemoryMiB: w.freeMemoryMiB,
    })),
    jobs: report.readyQueue.jobs.slice(0, 64).map(j => ({
      id: j.id, type: j.type, status: j.status,
      compatibleWorkers: j.compatibleWorkers,
      capacityAvailable: j.capacityAvailable,
      assignment: null, requiresCoordinatorAuthorization: true,
    })),
  };
}
