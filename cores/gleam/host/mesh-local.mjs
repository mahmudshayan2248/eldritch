// Optional trusted coordinator-local fallback executor for short-lived cron.
// Only processes the same two allowlisted pure work types as remote nodes.
import { dataDirectory } from "./store.mjs";
import { claimJob, finishJob, failJob } from "./mesh-state.mjs";
import { executeWork } from "./mesh-work.mjs";

export function localWorkOnce(directory = dataDirectory(), workerId = "host-local", now = Date.now()) {
  const claimed = claimJob(directory, workerId, now);
  if (!claimed.job) {
    return { claimed: false, workerId };
  }
  const job = claimed.job;
  try {
    const result = executeWork(job.spec);
    const receipt = finishJob(directory, workerId, job.id,
      job.leaseId, job.fence, result, now);
    return {
      claimed: true, completed: true, workerId, jobId: job.id,
      duplicate: receipt.duplicate,
    };
  } catch (error) {
    try {
      failJob(directory, workerId, job.id,
        job.leaseId, job.fence, "local-executor-failed", now);
    } catch {
      // A lost/expired lease is already handled by the coordinator recovery path.
    }
    throw error;
  }
}
