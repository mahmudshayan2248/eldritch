// Independent Phase 5 worker agent for any owner-controlled Node 20+ machine.
// It calls ONLY a configured ELDRITCH coordinator. It does not accept remote
// instructions other than tightly validated, local deterministic work types.
import { executeWork, validateWork } from "./mesh-work.mjs";
import { sampleWorkerTelemetry, validateWorkerTelemetry } from "./phase22-worker-telemetry.mjs";
import { reliableHeartbeat } from "./phase23-heartbeat-reliability.mjs";
import { readCoordinatorJSON, waitForPoll } from "./worker-transport.mjs";
import { validateClaim, validateCompletion } from "./worker-protocol.mjs";
import { readCompletion, saveCompletion, acknowledgeCompletion, resolveCompletion } from "./worker-outbox.mjs";

function settings(options = {}) {
  const rawUrl = options.url || process.env.ELDRITCH_COORDINATOR_URL;
  const workerId = options.workerId || process.env.ELDRITCH_WORKER_ID;
  const token = options.token || process.env.ELDRITCH_WORKER_TOKEN;
  if (typeof rawUrl !== "string" || !rawUrl) throw Error("Coordinator URL required");
  const parsed = new URL(rawUrl);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) ||
      parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname !== "/" || !loopback && parsed.port && parsed.port !== "443") {
    throw Error("Use an HTTPS coordinator URL; HTTP allowed only for loopback tests");
  }
  if (typeof workerId !== "string" || !/^[a-z][a-z0-9-]{1,47}$/.test(workerId)) {
    throw Error("Invalid ELDRITCH_WORKER_ID");
  }
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    throw Error("ELDRITCH_WORKER_TOKEN must be the generated 64-hex-character credential");
  }
  return { url: parsed.origin, workerId, token };
}

async function send(config, endpoint, payload, fetchImpl) {
  const response = await fetchImpl(config.url + "/api/v1/mesh/" + endpoint, {
    method: "POST",
    headers: {
      "authorization": "Bearer " + config.token,
      "x-eldritch-worker-id": config.workerId,
      "content-type": "application/json",
      "accept": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
  const body = await readCoordinatorJSON(response);
  if (!response.ok) {
    throw Error("Coordinator " + endpoint + " rejected operation (" +
      response.status + ")");
  }
  if (!body || typeof body !== "object") throw Error("Invalid coordinator response");
  return body.data;
}

export async function reconcileCompletion(options = {}) {
  if (options.acknowledgement !== "RESOLVE_WORKER_RECEIPT") throw Error("Explicit RESOLVE_WORKER_RECEIPT required");
  const config = settings(options);
  const dir = options.receiptDirectory || process.env.ELDRITCH_WORKER_DATA;
  if (!dir) throw Error("Worker data directory required");
  const pending = readCompletion(dir, config);
  if (!pending) return { resolved: false };
  const evidence = await send(config, "receipt-status", { jobId: pending.job.id,
    leaseId: pending.job.leaseId, fence: pending.job.fence }, options.fetchImpl || globalThis.fetch);
  resolveCompletion(dir, config, pending, evidence);
  return { resolved: true, jobId: pending.job.id, status: evidence.status };
}

export async function workOnce(options = {}) {
  const config = settings(options);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const receiptDirectory = options.receiptDirectory || process.env.ELDRITCH_WORKER_DATA;
  const pending = receiptDirectory ? readCompletion(receiptDirectory, config) : null;
  if (pending) {
    const receipt = await complete(config, pending.job, pending.result, fetchImpl);
    acknowledgeCompletion(receiptDirectory, config, pending);
    return { claimed: false, completed: true, recovered: true, workerId: config.workerId,
      jobId: pending.job.id, duplicate: receipt.duplicate, type: specType(pending.job.spec) };
  }
  // Aggregate OS counters only; no hostname, IP address, environment,
  // process list, serial identifier or executable capability is transferred.
  // Existing unmodified workers can still send {} to this same endpoint.
  const sample = options.telemetry === undefined ?
    sampleWorkerTelemetry() : options.telemetry;
  await reliableHeartbeat(
    payload => send(config, "heartbeat", payload, fetchImpl),
    validateWorkerTelemetry(sample),
    options.heartbeatWait,
  );
  const claim = await send(config, "claim", {}, fetchImpl);
  const job = validateClaim(claim);
  if (job === null) return { claimed: false, workerId: config.workerId };
  let output;
  try {
    const spec = validateWork(job.spec);
    output = executeWork(spec);
  } catch (error) {
    await send(config, "fail", {
      jobId: job.id, leaseId: job.leaseId, fence: job.fence,
      reason: "local-work-validation-failed",
    }, fetchImpl);
    return { claimed: true, completed: false, error: String(error.message).slice(0, 160) };
  }
  const persisted = { job, result: output };
  if (receiptDirectory) saveCompletion(receiptDirectory, config, persisted);
  const receipt = await complete(config, job, output, fetchImpl);
  if (receiptDirectory) acknowledgeCompletion(receiptDirectory, config, persisted);
  return {
    claimed: true, completed: true, workerId: config.workerId,
    jobId: job.id, duplicate: receipt.duplicate, type: specType(job.spec),
  };
}

async function complete(config, job, output, fetchImpl) {
  const completion = {
    jobId: job.id, leaseId: job.leaseId, fence: job.fence, result: output,
  };
  let receipt;
  // Only retry ambiguous transport failures. Reuse the exact fenced receipt
  // and result; authorization/interlock/schema failures are never retried.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      receipt = await send(config, "complete", completion, fetchImpl);
      break;
    } catch (error) {
      if (attempt === 1 || !["TypeError", "TimeoutError", "AbortError"].includes(error.name)) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  validateCompletion(receipt, job.id);
  return receipt;
}

function specType(spec) {
  return typeof spec === "object" && spec !== null ? spec.type : null;
}

export async function runWorker(options = {}) {
  const interval = Number(options.intervalMs ??
    process.env.ELDRITCH_WORKER_POLL_MS ?? 15_000);
  if (!Number.isSafeInteger(interval) || interval < 5000 || interval > 300_000) {
    throw Error("Worker poll interval must be between 5 seconds and 5 minutes");
  }
  settings(options);
  const controller = new AbortController();
  const shutdown = () => controller.abort();
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    while (!controller.signal.aborted) {
      try {
        const result = await workOnce(options);
        if (result.claimed || result.recovered) console.log(JSON.stringify(result));
      } catch (error) {
        console.error("ELDRITCH worker:", String(error.message).slice(0, 200));
      }
      if (controller.signal.aborted) break;
      await waitForPoll(interval, controller.signal);
    }
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  const action = process.argv[2] || "once";
  (action === "once" ? workOnce().then(console.log) :
    action === "resolve" ? reconcileCompletion({ acknowledgement: process.argv[3] }).then(console.log) :
    action === "run" ? runWorker() :
    Promise.reject(Error("Usage: node host/worker.mjs once|run|resolve RESOLVE_WORKER_RECEIPT")))
    .catch(error => {
      console.error("ELDRITCH worker error:", error.message);
      process.exitCode = 2;
    });
}
