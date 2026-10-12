// Independent Phase 5 worker agent for any owner-controlled Node 20+ machine.
// It calls ONLY a configured ELDRITCH coordinator. It does not accept remote
// instructions other than tightly validated, local deterministic work types.
import { executeWork, validateWork } from "./mesh-work.mjs";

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
  if (Number(response.headers.get("content-length")) > 128 * 1024) {
    throw Error("Coordinator response exceeded 128 KiB");
  }
  const message = await response.text();
  if (Buffer.byteLength(message) > 128 * 1024) {
    throw Error("Coordinator response exceeded 128 KiB");
  }
  let body;
  try { body = JSON.parse(message); }
  catch { throw Error("Coordinator returned invalid JSON"); }
  if (!response.ok) {
    throw Error("Coordinator " + endpoint + " rejected operation (" +
      response.status + "): " + String(body.error || "unknown").slice(0, 160));
  }
  if (!body || typeof body !== "object") throw Error("Invalid coordinator response");
  return body.data;
}

export async function workOnce(options = {}) {
  const config = settings(options);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  await send(config, "heartbeat", {}, fetchImpl);
  const claim = await send(config, "claim", {}, fetchImpl);
  if (!claim || !claim.job) return { claimed: false, workerId: config.workerId };
  const job = claim.job;
  // Reject any unexpected work contract BEFORE attempting local processing.
  if (typeof job.id !== "string" || typeof job.leaseId !== "string" ||
      !Number.isSafeInteger(job.fence)) {
    throw Error("Coordinator supplied invalid lease");
  }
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
  const receipt = await send(config, "complete", {
    jobId: job.id, leaseId: job.leaseId, fence: job.fence, result: output,
  }, fetchImpl);
  return {
    claimed: true, completed: true, workerId: config.workerId,
    jobId: job.id, duplicate: Boolean(receipt?.duplicate),
    type: specType(job.spec),
  };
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
        if (result.claimed) console.log(JSON.stringify(result));
      } catch (error) {
        console.error("ELDRITCH worker:", String(error.message).slice(0, 200));
      }
      if (controller.signal.aborted) break;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, interval);
        controller.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  const action = process.argv[2] || "once";
  (action === "once" ? workOnce().then(console.log) :
    action === "run" ? runWorker() :
    Promise.reject(Error("Usage: node host/worker.mjs once|run")))
    .catch(error => {
      console.error("ELDRITCH worker error:", error.message);
      process.exitCode = 2;
    });
}
