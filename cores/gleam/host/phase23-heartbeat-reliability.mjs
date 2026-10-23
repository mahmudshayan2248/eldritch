// Phase 23: bounded retry for worker heartbeat response loss.
// Heartbeat is idempotent and carries only six aggregate telemetry fields.
// Never retry server authorization/schema/safety rejections.
export const MAX_HEARTBEAT_ATTEMPTS = 3;
export function retryableHeartbeatError(err) {
  return err instanceof Error &&
    ["TypeError","AbortError","TimeoutError"].includes(err.name);
}

export async function reliableHeartbeat(sendOnce, telemetry, wait =
  ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
  if (typeof sendOnce !== "function" || typeof wait !== "function") {
    throw Error("Reliable heartbeat requires explicit transport");
  }
  // Identical sample is replayed; do not resample the machine or create a
  // claim during ambiguous heartbeat retries.
  for (let attempt=1;attempt<=MAX_HEARTBEAT_ATTEMPTS;attempt++) {
    try { return await sendOnce({telemetry}); }
    catch (error) {
      if (!retryableHeartbeatError(error) ||
          attempt===MAX_HEARTBEAT_ATTEMPTS) throw error;
      await wait(75*attempt);
    }
  }
  throw Error("Unreachable heartbeat retry state");
}
