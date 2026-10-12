// Phase 8: separate-process, real loopback HTTP recovery drill.
// ALWAYS uses an isolated temporary directory. No Hostinger account,
// external network, user's existing ELDRITCH state or real Mac mini.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { birth, status } from "../host/runtime.mjs";
import { provisionWorker, submitJob, listJobs } from "../host/mesh-state.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_OUTPUT = 16 * 1024;
const TIMEOUT_MS = 15_000;

function privateEnv(dir, extra = {}) {
  const env = {
    ...process.env,
    ELDRITCH_NATIVE_DATA: dir,
    ELDRITCH_NATIVE_HOST: "127.0.0.1",
    ELDRITCH_NATIVE_PORT: "0",
    ELDRITCH_NATIVE_WEB_MODE: "0",
    ...extra,
  };
  delete env.PORT;
  return env;
}

async function startCoordinator(dir, adminToken) {
  const child = spawn(process.execPath, ["host/cli.mjs", "serve"], {
    cwd: project,
    env: privateEnv(dir, { ELDRITCH_NATIVE_TOKEN: adminToken }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let buffered = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        reject(new Error("Coordinator startup timed out"));
      }
    }, TIMEOUT_MS);
    const failure = (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(new Error("Coordinator failed to start: " + message.slice(0, 180)));
    };
    child.once("error", error => failure(error.message));
    child.once("exit", code => failure("exit code " + code));
    child.stdout.on("data", chunk => {
      if (settled) return;
      buffered += chunk.toString("utf8");
      if (buffered.length > MAX_OUTPUT) return failure("excessive startup output");
      const match = /listening on 127\.0\.0\.1:(\d+)/.exec(buffered);
      if (!match) return;
      settled = true;
      clearTimeout(timer);
      resolve({ child, url: "http://127.0.0.1:" + match[1], pid: child.pid });
    });
    child.stderr.on("data", chunk => {
      buffered += chunk.toString("utf8").slice(0, 1000);
      if (buffered.length > MAX_OUTPUT) failure("excessive startup output");
    });
  });
}

async function stopCoordinator(coordinator) {
  if (!coordinator || coordinator.child.exitCode !== null) return;
  const { child } = coordinator;
  await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
    }, 3_000);
    child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function executeWorker(dir, url, workerId, token) {
  const child = spawn(process.execPath, ["host/worker.mjs", "once"], {
    cwd: project,
    env: privateEnv(dir, {
      ELDRITCH_COORDINATOR_URL: url,
      ELDRITCH_WORKER_ID: workerId,
      ELDRITCH_WORKER_TOKEN: token,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let stdout = "", stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Isolated worker exceeded execution deadline"));
    }, TIMEOUT_MS);
    child.stdout.on("data", chunk => {
      stdout += chunk.toString();
      if (stdout.length > MAX_OUTPUT) child.kill("SIGKILL");
    });
    child.stderr.on("data", chunk => {
      stderr += chunk.toString();
      if (stderr.length > MAX_OUTPUT) child.kill("SIGKILL");
    });
    child.on("error", reject);
    child.on("close", code => {
      clearTimeout(timeout);
      if (code !== 0) return reject(new Error(
        "Worker process failed (" + code + "): " + stderr.slice(0, 160)));
      // Worker CLI outputs a JavaScript object, not necessarily JSON.
      if (!stdout.includes("completed: true") && !stdout.includes("completed: false")) {
        return reject(new Error("Worker produced no recognizable outcome"));
      }
      resolve({ pid: child.pid, outputReceived: true });
    });
  });
}

export async function runTopologyDrill() {
  const data = mkdtempSync(join(tmpdir(), "eldritch-phase8-topology-"));
  const adminToken = randomBytes(32).toString("hex");
  const workerId = "test-worker";
  let coordinator = null;
  try {
    const original = birth(data).id;
    const provisioned = provisionWorker(data, workerId);
    const queued = submitJob(data, {
      type: "numeric_profile", samples: [4, 8, 12, 16],
    }, "phase8:recovery-canary");
    coordinator = await startCoordinator(data, adminToken);
    const firstPid = coordinator.pid;
    const healthy = await fetch(coordinator.url + "/health");
    if (!healthy.ok) throw new Error("Initial coordinator is not reachable");
    await stopCoordinator(coordinator);
    coordinator = null;
    const restarted = await startCoordinator(data, adminToken);
    coordinator = restarted;
    if (restarted.pid === firstPid) throw new Error("Coordinator PID did not change");
    const workerRun = await executeWorker(
      data, restarted.url, workerId, provisioned.token);
    const jobs = listJobs(data);
    if (jobs.length !== 1 || jobs[0].state !== "done" ||
        jobs[0].attempts !== 1 || jobs[0].id !== queued.job.id ||
        status(data).identity !== original) {
      throw new Error("Durable queue or identity continuity check failed");
    }
    return {
      mode: "local-loopback-simulation",
      passed: true,
      separateCoordinatorProcesses: true,
      independentWorkerProcess: workerRun.pid !== restarted.pid,
      coordinatorRestarted: true,
      identityPreserved: true,
      jobCompletedExactlyOnce: jobs[0].state === "done" && jobs[0].attempts === 1,
      verifiedResult: jobs[0].result?.type === "numeric_profile",
      endpoint: "127.0.0.1 (private temporary port)",
      realHostingerValidated: false,
      physicalMacMiniValidated: false,
    };
  } finally {
    if (coordinator) await stopCoordinator(coordinator);
    rmSync(data, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  runTopologyDrill().then(result => {
    console.log(JSON.stringify(result, null, 2));
  }).catch(error => {
    console.error("Phase 8 topology drill failed:", error.message);
    process.exitCode = 2;
  });
}
