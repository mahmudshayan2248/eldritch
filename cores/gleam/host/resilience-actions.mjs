// Operator-only safe-mode controller. All worker receipts are fenced while
// work is blocked. Resume revokes old leases BEFORE enabling new claims.
import { dataDirectory } from "./store.mjs";
import { changeInterlock, interlockStatus } from "./resilience-state.mjs";
import { revokeActiveLeases } from "./mesh-state.mjs";
import { doctor } from "./resilience-doctor.mjs";

export function engageInterlock(
  directory = dataDirectory(), target, acknowledgement,
  reason = "operator-request", now = Date.now(),
) {
  if (!["paused", "emergency"].includes(target)) {
    throw Error("Expected paused or emergency safety mode");
  }
  const state = changeInterlock(directory, target, acknowledgement, reason, now);
  // A failed revocation leaves the interlock engaged; the operator can
  // safely rerun this command after repairing the queue.
  const revocation = revokeActiveLeases(directory, "operator-safety-interlock", now);
  return { state, revocation };
}

export function resumeInterlock(
  directory = dataDirectory(), acknowledgement, now = Date.now(),
) {
  if (acknowledgement !== "RESUME_ELDRITCH") {
    throw Error("Explicit RESUME_ELDRITCH acknowledgement is required");
  }
  if (interlockStatus(directory).mode === "running") {
    return { state: interlockStatus(directory), unchanged: true };
  }
  // Old receipts cannot be revived just because the stop state clears.
  const revocation = revokeActiveLeases(directory, "operator-safety-interlock", now);
  const health = doctor(directory, now);
  if (!health.ok) {
    throw Error("Cannot resume while critical diagnostics or disk budget checks fail");
  }
  return {
    state: changeInterlock(directory, "running", acknowledgement, "operator-resume", now),
    revocation,
    diagnosticsPassed: true,
  };
}
