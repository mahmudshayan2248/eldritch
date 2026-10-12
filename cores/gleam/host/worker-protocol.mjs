// Validate the coordinator's untrusted protocol before executing local work.
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateClaim(claim) {
  if (!object(claim) || !Number.isSafeInteger(claim.coordinatorMs) ||
      claim.coordinatorMs < 0 || !Object.hasOwn(claim, "job")) {
    throw Error("Coordinator supplied invalid claim response");
  }
  if (claim.job === null) return null;
  const job = claim.job;
  if (!object(job) || typeof job.id !== "string" ||
      job.id.length < 1 || job.id.length > 128 ||
      typeof job.leaseId !== "string" || job.leaseId.length < 1 ||
      job.leaseId.length > 128 || !Number.isSafeInteger(job.fence) ||
      job.fence < 1 || !Number.isSafeInteger(job.expiresAt) ||
      job.expiresAt <= claim.coordinatorMs ||
      job.expiresAt - claim.coordinatorMs > 60_000) {
    throw Error("Coordinator supplied invalid lease");
  }
  // Compare with the coordinator timestamp, not the worker's potentially
  // skewed wall clock. The coordinator remains authoritative on expiry.
  return job;
}

export function validateCompletion(receipt, jobId) {
  if (!object(receipt) || typeof receipt.duplicate !== "boolean" ||
      !object(receipt.job) || receipt.job.id !== jobId ||
      receipt.job.state !== "done") {
    throw Error("Coordinator supplied invalid completion acknowledgement");
  }
  return receipt;
}
