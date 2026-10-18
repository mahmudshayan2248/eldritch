// Phase 10: controlled local network-failure and recovery drill.
// Uses separate coordinator/worker processes and a loopback HTTP proxy that
// intentionally drops selected requests or responses. It never contacts an
// external endpoint and always deletes its isolated temporary state.
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { birth } from "../host/runtime.mjs";
import { readIdentity } from "../host/store.mjs";
import { provisionWorker, submitJob, listJobs, sweepExpired } from "../host/mesh-state.mjs";
import { executeWork } from "../host/mesh-work.mjs";
import { engageInterlock, resumeInterlock } from "../host/resilience-actions.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_OUTPUT = 16 * 1024;
const TIMEOUT_MS = 15_000;
// Allow independent child processes to start under heavily loaded CI runners.
// Expiry is still explicitly tested with a real timer and stale-fence rejection.
const LEASE_MS = 5_000;
const BACKOFF_MS = 50;

// The drill itself is a second local writer while the coordinator heartbeat
// runs. Retry only definite pre-write lock contention, never ambiguous I/O.
async function fixtureWrite(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return operation(); } catch (error) {
      if (attempt >= 99 || error.message !== "Another ELDRITCH process currently holds the lock") throw error;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
}

function privateEnv(dir, extra = {}) {
  const env = {
    ...process.env,
    ELDRITCH_NATIVE_DATA: dir,
    ELDRITCH_NATIVE_HOST: "127.0.0.1",
    ELDRITCH_NATIVE_PORT: "0",
    ELDRITCH_NATIVE_WEB_MODE: "0",
    ELDRITCH_MESH_LEASE_MS: String(LEASE_MS),
    ELDRITCH_MESH_BACKOFF_BASE_MS: String(BACKOFF_MS),
    ...extra,
  };
  delete env.PORT;
  return env;
}

async function startCoordinator(dir, token) {
  const child = spawn(process.execPath, ["host/cli.mjs", "serve"], {
    cwd: project, env: privateEnv(dir, { ELDRITCH_NATIVE_TOKEN: token }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolveStart, reject) => {
    let output = "";
    let settled = false;
    let timer;
    const fail = message => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(new Error("Coordinator failed to start: " + message));
    };
    timer = setTimeout(() => fail("startup timed out"), TIMEOUT_MS);
    child.once("error", error => fail(error.message));
    child.once("exit", code => fail("exit code " + code));
    child.stdout.on("data", chunk => {
      output += chunk.toString("utf8");
      if (output.length > MAX_OUTPUT) return fail("excessive startup output");
      const match = /listening on 127\.0\.0\.1:(\d+)/.exec(output);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      resolveStart({ child, url: "http://127.0.0.1:" + match[1], pid: child.pid });
    });
    child.stderr.on("data", chunk => {
      output += chunk.toString("utf8").slice(0, 1000);
      if (output.length > MAX_OUTPUT) fail("excessive startup output");
    });
  });
}

async function stopCoordinator(coordinator) {
  if (!coordinator || coordinator.child.exitCode !== null) return;
  await new Promise(resolveStop => {
    const timer = setTimeout(() => coordinator.child.kill("SIGKILL"), 3_000);
    coordinator.child.once("close", () => {
      clearTimeout(timer);
      resolveStop();
    });
    coordinator.child.kill("SIGTERM");
  });
}

function startProxy(targetUrl, control) {
  const server = http.createServer(async (request, response) => {
    let raw = "";
    try {
      const path = request.url.split("?")[0];
      const workerId = request.headers["x-eldritch-worker-id"];
      for await (const chunk of request) {
        raw += chunk.toString("utf8");
        if (Buffer.byteLength(raw) > 16 * 1024) throw Error("proxy request too large");
      }
      // Drop the request before it reaches the coordinator. This simulates a
      // worker disconnect during processing, leaving the committed lease live.
      if (path.endsWith("/complete") && control.dropCompleteFor.has(workerId)) {
        response.destroy();
        return;
      }
      const target = await fetch(targetUrl + request.url, {
        method: request.method,
        headers: request.headers,
        body: raw || undefined,
        signal: AbortSignal.timeout(5_000),
      });
      const body = await target.arrayBuffer();
      if (path.endsWith("/complete") && control.dropCompleteResponseOnce) {
        control.dropCompleteResponseOnce = false;
        response.destroy();
        return;
      }
      if (path.endsWith("/claim")) {
        const value = JSON.parse(Buffer.from(body).toString("utf8"));
        if (value.data?.job) control.receipts.set(workerId, value.data.job);
        if (control.dropClaimResponseOnce) {
          control.dropClaimResponseOnce = false;
          response.destroy();
          return;
        }
      }
      response.writeHead(target.status, Object.fromEntries(target.headers));
      response.end(Buffer.from(body));
    } catch {
      if (!response.destroyed) response.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  return new Promise(resolveProxy => server.once("listening", () => {
    resolveProxy({ server, url: "http://127.0.0.1:" + server.address().port });
  }));
}

async function runWorker(dir, url, workerId, token, expectFailure = false) {
  const child = spawn(process.execPath, ["host/worker.mjs", "once"], {
    cwd: project,
    env: privateEnv(dir, {
      ELDRITCH_COORDINATOR_URL: url,
      ELDRITCH_WORKER_ID: workerId,
      ELDRITCH_WORKER_TOKEN: token,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolveWorker, reject) => {
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("worker exceeded execution deadline"));
    }, TIMEOUT_MS);
    const append = (chunk, errorOutput) => {
      if (errorOutput) stderr += chunk.toString();
      else stdout += chunk.toString();
      if (stdout.length + stderr.length > MAX_OUTPUT) child.kill("SIGKILL");
    };
    child.stdout.on("data", chunk => append(chunk, false));
    child.stderr.on("data", chunk => append(chunk, true));
    child.once("error", reject);
    child.once("close", code => {
      clearTimeout(timer);
      if (stdout.length + stderr.length > MAX_OUTPUT) {
        reject(new Error("worker exceeded output budget"));
        return;
      }
      if (expectFailure && code !== 2) {
        reject(new Error("injected failure did not produce the expected worker error exit"));
        return;
      }
      if (!expectFailure && code !== 0) {
        reject(new Error("worker failed: " + stderr.slice(0, 180)));
        return;
      }
      resolveWorker({ pid: child.pid, code, stdout, stderr });
    });
  });
}

async function waitForLeaseExpiry() {
  await new Promise(resolveWait => setTimeout(resolveWait, LEASE_MS + 150));
}

async function rawComplete(url, workerId, token, receipt, result) {
  return fetch(url + "/api/v1/mesh/complete", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "x-eldritch-worker-id": workerId,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jobId: receipt.id, leaseId: receipt.leaseId, fence: receipt.fence, result,
    }),
  });
}

export async function runNetworkFailureDrill() {
  const data = mkdtempSync(join(tmpdir(), "eldritch-phase10-network-"));
  const adminToken = randomBytes(32).toString("hex");
  const previousLease = process.env.ELDRITCH_MESH_LEASE_MS;
  const previousBackoff = process.env.ELDRITCH_MESH_BACKOFF_BASE_MS;
  process.env.ELDRITCH_MESH_LEASE_MS = String(LEASE_MS);
  process.env.ELDRITCH_MESH_BACKOFF_BASE_MS = String(BACKOFF_MS);
  let coordinator = null;
  let proxy = null;
  const control = { dropClaimResponseOnce: true, dropCompleteFor: new Set(), receipts: new Map() };
  try {
    const identity = birth(data).id;
    const workerA = provisionWorker(data, "worker-a");
    const workerB = provisionWorker(data, "worker-b");
    const first = await fixtureWrite(() => submitJob(data, { type: "text_analysis", text: "claim recovery" }, "failure:claim"));
    coordinator = await startCoordinator(data, adminToken);
    proxy = await startProxy(coordinator.url, control);

    // 1-2: commit the claim, then lose the first response. The next worker
    // process must recover the same live lease and complete exactly once.
    const lostClaim = await runWorker(data, proxy.url, "worker-a", workerA.token, true);
    const originalReceipt = control.receipts.get("worker-a");
    const recovered = await runWorker(data, proxy.url, "worker-a", workerA.token);
    const recoveredReceipt = control.receipts.get("worker-a");
    const firstState = listJobs(data).find(job => job.id === first.job.id);
    if (firstState.state !== "done" || firstState.attempts !== 1 ||
        originalReceipt?.leaseId !== recoveredReceipt?.leaseId ||
        originalReceipt?.fence !== recoveredReceipt?.fence ||
        !lostClaim.stderr || !recovered.stdout.includes("completed: true")) {
      throw Error("lost-claim recovery did not preserve the original lease");
    }

    // 3-5: drop worker A's completion, expire the lease, let B finish, then
    // replay A's old receipt and require fencing rejection.
    const second = await fixtureWrite(() => submitJob(data, { type: "numeric_profile", samples: [2, 4, 8] }, "failure:expiry"));
    control.dropCompleteFor.add("worker-a");
    await runWorker(data, proxy.url, "worker-a", workerA.token, true);
    const oldReceipt = control.receipts.get("worker-a");
    control.dropCompleteFor.delete("worker-a");
    await waitForLeaseExpiry();
    if ((await fixtureWrite(() => sweepExpired(data))).expired !== 1) throw Error("worker lease did not expire");
    await new Promise(resolveWait => setTimeout(resolveWait, BACKOFF_MS * 4));
    const otherWorker = await runWorker(data, proxy.url, "worker-b", workerB.token);
    const stale = await rawComplete(
      coordinator.url, "worker-a", workerA.token, oldReceipt,
      executeWork(oldReceipt.spec),
    );
    const staleBody = await stale.json();
    const secondState = listJobs(data).find(job => job.id === second.job.id);
    if (stale.status !== 400 || secondState.state !== "done" ||
        !/Stale, expired, or unauthorized lease receipt/.test(staleBody.error) ||
        secondState.attempts !== 2 ||
        !otherWorker.stdout.includes("completed: true")) {
      throw Error("expired lease was not reassigned or stale completion was accepted: " +
        JSON.stringify({ stale: stale.status, state: secondState.state,
          attempts: secondState.attempts, workerOutput: otherWorker.stdout,
          workerError: otherWorker.stderr }));
    }

    // 6: commit a lease, restart the coordinator, then reconnect the same
    // worker and complete the durable lease through the real HTTP route.
    const third = await fixtureWrite(() => submitJob(data, { type: "text_analysis", text: "restart recovery" }, "failure:restart"));
    const claimed = await fetch(coordinator.url + "/api/v1/mesh/claim", {
      method: "POST",
      headers: {
        authorization: "Bearer " + workerA.token,
        "x-eldritch-worker-id": "worker-a",
        "content-type": "application/json",
      }, body: "{}",
    });
    if (!claimed.ok) throw Error("could not create interrupted lease");
    const interruptedReceipt = (await claimed.json()).data.job;
    const previousPid = coordinator.pid;
    await stopCoordinator(coordinator);
    coordinator = await startCoordinator(data, adminToken);
    await new Promise(resolveClose => proxy.server.close(resolveClose));
    proxy = await startProxy(coordinator.url, control);
    await runWorker(data, proxy.url, "worker-a", workerA.token);
    const thirdState = listJobs(data).find(job => job.id === third.job.id);
    const restartedReceipt = control.receipts.get("worker-a");
    if (thirdState.state !== "done" || thirdState.attempts !== 1 ||
        coordinator.pid === previousPid ||
        interruptedReceipt.leaseId !== restartedReceipt.leaseId ||
        interruptedReceipt.fence !== restartedReceipt.fence ||
        readIdentity(data).id !== identity) {
      throw Error("coordinator restart did not recover identity and durable lease");
    }

    // 7: three dropped completions, expiry and backoff produce a dead letter;
    // no fourth attempt is allowed.
    const dead = await fixtureWrite(() => submitJob(data, { type: "text_analysis", text: "dead letter" }, "failure:dead-letter"));
    for (let attempt = 0; attempt < 3; attempt++) {
      control.dropCompleteFor.add("worker-a");
      await runWorker(data, proxy.url, "worker-a", workerA.token, true);
      control.dropCompleteFor.delete("worker-a");
      await waitForLeaseExpiry();
      await fixtureWrite(() => sweepExpired(data));
      await new Promise(resolveWait => setTimeout(resolveWait, BACKOFF_MS * 4));
    }
    const deadState = listJobs(data).find(job => job.id === dead.job.id);
    if (deadState.state !== "dead" || deadState.attempts !== 3) {
      throw Error("repeated network failures did not reach bounded dead-letter state");
    }
    const noFourthAttempt = await runWorker(data, proxy.url, "worker-b", workerB.token);
    if (!noFourthAttempt.stdout.includes("claimed: false") ||
        listJobs(data).find(job => job.id === dead.job.id).attempts !== 3) {
      throw Error("dead-letter job was offered after maximum attempts");
    }
    const acknowledged = await fixtureWrite(() => submitJob(data,
      { type: "text_analysis", text: "lost completion acknowledgement" }, "failure:ack"));
    control.dropCompleteResponseOnce = true;
    const ackWorker = await runWorker(data, proxy.url, "worker-b", workerB.token);
    const ackState = listJobs(data).find(job => job.id === acknowledged.job.id);
    if (!ackWorker.stdout.includes("duplicate: true") || ackState.attempts !== 1 ||
        ackState.state !== "done" || control.dropCompleteResponseOnce) {
      throw Error("completion acknowledgement recovery failed");
    }
    const stoppedJob = await fixtureWrite(() => submitJob(data,
      { type: "text_analysis", text: "stop reconnect" }, "failure:stop"));
    control.dropCompleteFor.add("worker-a");
    await runWorker(data, proxy.url, "worker-a", workerA.token, true);
    control.dropCompleteFor.delete("worker-a");
    const stoppedReceipt = control.receipts.get("worker-a");
    await fixtureWrite(() => engageInterlock(data, "emergency", "EMERGENCY_STOP_ELDRITCH"));
    const blocked = await runWorker(data, proxy.url, "worker-a", workerA.token, true);
    if (!blocked.stderr.includes("423")) throw Error("reconnecting worker bypassed stop");
    const stoppedComplete = await rawComplete(coordinator.url, "worker-a", workerA.token,
      stoppedReceipt, executeWork(stoppedReceipt.spec));
    if (stoppedComplete.status !== 423) throw Error("stopped completion was not blocked");
    await stoppedComplete.arrayBuffer();
    await fixtureWrite(() => resumeInterlock(data, "RESUME_ELDRITCH"));
    const resumedComplete = await rawComplete(coordinator.url, "worker-a", workerA.token,
      stoppedReceipt, executeWork(stoppedReceipt.spec));
    if (resumedComplete.status !== 400) throw Error("resume revived stopped receipt");
    await resumedComplete.arrayBuffer();
    const pendingStop = listJobs(data).find(job => job.id === stoppedJob.job.id);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, pendingStop.readyAt - Date.now()) + 20));
    await runWorker(data, proxy.url, "worker-b", workerB.token);
    if (listJobs(data).find(job => job.id === stoppedJob.job.id).state !== "done") {
      throw Error("resumed job could not recover with a new lease");
    }
    return {
      mode: "local-loopback-failure-injection",
      passed: true,
      separateCoordinatorProcesses: true,
      independentWorkerProcesses: true,
      claimResponseLost: true,
      originalLeaseRecovered: true,
      completionAcknowledgementRecovered: true,
      emergencyReconnectFenced: true,
      expiredLeaseReassigned: true,
      staleCompletionRejected: true,
      coordinatorRestartRecovered: true,
      deadLetterAfterAttempts: deadState.attempts,
      identityPreserved: readIdentity(data).id === identity,
      realHostingerValidated: false,
      physicalMacMiniValidated: false,
    };
  } finally {
    if (proxy) await new Promise(resolveClose => proxy.server.close(resolveClose));
    if (coordinator) await stopCoordinator(coordinator);
    if (previousLease === undefined) delete process.env.ELDRITCH_MESH_LEASE_MS;
    else process.env.ELDRITCH_MESH_LEASE_MS = previousLease;
    if (previousBackoff === undefined) delete process.env.ELDRITCH_MESH_BACKOFF_BASE_MS;
    else process.env.ELDRITCH_MESH_BACKOFF_BASE_MS = previousBackoff;
    rmSync(data, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  runNetworkFailureDrill().then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
      console.error("Phase 10 network failure drill failed:", error.message);
      process.exitCode = 2;
    });
}
