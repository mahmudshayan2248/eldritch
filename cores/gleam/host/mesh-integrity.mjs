// Validate persisted job invariants before exposing or mutating the ledger.
import { workFingerprint, verifyResult } from "./mesh-work.mjs";

const integer = value => Number.isSafeInteger(value) && value >= 0;
const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 128;

export function validatePersistedJob(job, workerIds) {
  if (!identifier(job.id) || !integer(job.createdAt) || !integer(job.updatedAt) ||
      job.specFingerprint !== workFingerprint(job.spec) ||
      job.sourceHash !== (job.spec.sourceHash ?? null)) {
    throw Error("Mesh job identity, provenance or fingerprint mismatch");
  }
  if (job.state === "leased") {
    const lease = job.lease;
    if (!lease || !workerIds.has(lease.workerId) ||
        !identifier(lease.leaseId) || lease.fence !== job.fence ||
        job.attempts < 1 || !integer(lease.issuedAt) ||
        !integer(lease.expiresAt) || lease.expiresAt <= lease.issuedAt ||
        job.receipt !== null || job.result !== null) {
      throw Error("Invalid persisted mesh lease");
    }
  } else if (job.lease !== null) {
    throw Error("Inactive mesh job retains a lease");
  }
  if (job.state === "done") {
    const receipt = job.receipt;
    if (!receipt || !workerIds.has(receipt.workerId) ||
        !identifier(receipt.leaseId) || receipt.fence !== job.fence ||
        job.attempts < 1) {
      throw Error("Invalid persisted mesh completion receipt");
    }
    verifyResult(job.spec, job.result);
  } else if (job.receipt !== null || job.result !== null) {
    throw Error("Unfinished mesh job retains a completion");
  }
  if ((job.state === "pending" || job.state === "leased") && !integer(job.readyAt)) {
    throw Error("Invalid persisted mesh retry deadline");
  }
}
