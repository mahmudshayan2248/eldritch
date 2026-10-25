// Read-only capacity projection for the Phase 26 command center.
export function capacityView(report) {
  if (!report || report.readOnly !== true || !Array.isArray(report.workers)) {
    return { status: 'unavailable', workers: [] };
  }
  return { status: 'available', workers: report.workers.map(w => ({
    id: w.id, online: w.online, capacityStatus: w.capacityStatus,
    telemetryAgeMs: w.telemetryAgeMs,
  })) };
}
