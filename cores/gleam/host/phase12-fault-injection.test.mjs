// Phase 12: bounded network fault matrix for owner-controlled workers.
// Uses isolated loopback HTTP and disposable local directories only.
// Deliberately avoids external workers, real network partitions, and host deployment.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { birth } from "./runtime.mjs";
import { serve } from "./cli.mjs";
import { workOnce, reconcileCompletion } from "./worker.mjs";
import { executeWork } from "./mesh-work.mjs";
import { readCompletion } from "./worker-outbox.mjs";
import {
  provisionWorker, submitJob, claimJob, finishJob,
  sweepExpired, listJobs, listWorkers, meshStatus,
} from "./mesh-state.mjs";
import { changeInterlock } from "./resilience-state.mjs";

async function fixture(t, key) {
  const data = mkdtempSync(join(tmpdir(), "eldritch-phase12-coordinator-"));
  const workerData = mkdtempSync(join(tmpdir(), "eldritch-phase12-worker-"));
  const originalEnv = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(process.env)) {
      if (!(name in originalEnv)) delete process.env[name];
    }
    Object.assign(process.env, originalEnv);
    rmSync(data, { recursive: true, force: true });
    rmSync(workerData, { recursive: true, force: true });
  });
  birth(data);
  const first = provisionWorker(data, "fault-worker-a");
  const second = provisionWorker(data, "fault-worker-b");
  const spec = { type: "numeric_profile", samples: [3, 7, 11, 19] };
  const created = submitJob(data, spec, "phase12:" + key);
  process.env.ELDRITCH_NATIVE_DATA = data;
  process.env.ELDRITCH_NATIVE_HOST = "127.0.0.1";
  process.env.ELDRITCH_NATIVE_PORT = "0";
  delete process.env.PORT;
  const server = serve();
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const a = { url, workerId: "fault-worker-a", token: first.token,
    receiptDirectory: workerData };
  const b = { url, workerId: "fault-worker-b", token: second.token };
  return { data, workerData, spec, created, a, b };
}

function workerCompletions(data) {
  return listWorkers(data).reduce((total, worker) => total + worker.registeredJobs, 0);
}

test("lost claim acknowledgement reuses the original lease after reconnect", async t => {
  const { data, workerData, a, created } = await fixture(t, "lost-claim");
  let dropped = 0;
  const fetchImpl = async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith("/claim")) {
      assert.equal(response.status, 200);
      await response.arrayBuffer(); // Coordinator already committed the lease.
      dropped++;
      throw new TypeError("fault: claim response dropped");
    }
    return response;
  };
  await assert.rejects(workOnce({ ...a, fetchImpl }), /claim response dropped/);
  assert.equal(dropped, 1);
  assert.equal(listJobs(data)[0].state, "leased");
  assert.equal(listJobs(data)[0].attempts, 1);
  assert.equal(readCompletion(workerData, a), null);
  const recovered = await workOnce(a);
  assert.equal(recovered.claimed, true);
  assert.equal(recovered.completed, true);
  assert.equal(recovered.jobId, created.job.id);
  assert.equal(listJobs(data)[0].state, "done");
  assert.equal(listJobs(data)[0].attempts, 1);
  assert.equal(workerCompletions(data), 1);
});

for (const stage of ["before-commit", "after-commit"]) {
  test("lost completion response " + stage + " recovers without duplicate execution credit", async t => {
    const { data, workerData, a, created } = await fixture(t, "lost-complete-" + stage);
    let attempts = 0;
    const fetchImpl = async (url, init) => {
      if (url.endsWith("/complete")) {
        attempts++;
        if (stage === "before-commit") {
          throw new TypeError("fault: completion transport severed");
        }
        const response = await fetch(url, init);
        assert.equal(response.status, 200);
        await response.arrayBuffer(); // Commit occurred; only its reply is lost.
        throw new TypeError("fault: completion reply lost");
      }
      return fetch(url, init);
    };
    await assert.rejects(workOnce({ ...a, fetchImpl }), /fault: completion/);
    assert.equal(attempts, 2); // The existing bounded retry policy.
    const pending = readCompletion(workerData, a);
    assert.ok(pending, "unacknowledged receipt must survive transport failure");
    assert.equal(pending.job.id, created.job.id);
    const state = listJobs(data)[0];
    assert.equal(state.state, stage === "after-commit" ? "done" : "leased");
    assert.equal(state.attempts, 1);
    const beforeRecovery = workerCompletions(data);
    assert.equal(beforeRecovery, stage === "after-commit" ? 1 : 0);
    assert.equal(readFileSync(join(workerData, "completion-outbox.json"), "utf8")
      .includes(a.token), false);

    const recovery = await workOnce(a);
    assert.equal(recovery.recovered, true);
    assert.equal(recovery.completed, true);
    assert.equal(recovery.claimed, false);
    assert.equal(recovery.duplicate, stage === "after-commit");
    assert.equal(readCompletion(workerData, a), null);
    assert.equal(listJobs(data)[0].state, "done");
    assert.equal(listJobs(data)[0].attempts, 1);
    assert.equal(workerCompletions(data), 1);
    assert.equal(meshStatus(data).counts.done, 1);
  });
}

test("partitioned worker loses lease, replacement wins, and emergency allows read-only stale reconciliation", async t => {
  const { data, workerData, spec, a, b, created } = await fixture(t, "partition-failover");
  let lost = 0;
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/complete")) {
      lost++;
      throw new TypeError("fault: coordinator unreachable for completion");
    }
    return fetch(url, init);
  };
  await assert.rejects(workOnce({ ...a, fetchImpl }), /coordinator unreachable/);
  assert.equal(lost, 2);
  const pending = readCompletion(workerData, a);
  assert.ok(pending);
  assert.equal(pending.job.id, created.job.id);
  const initial = listJobs(data)[0];
  assert.equal(initial.state, "leased");
  assert.equal(initial.attempts, 1);
  assert.equal(sweepExpired(data, initial.lease.expiresAt).expired, 1);
  const next = listJobs(data)[0];
  assert.equal(next.state, "pending");
  assert.equal(claimJob(data, b.workerId, next.readyAt - 1).job, null);
  const replacement = claimJob(data, b.workerId, next.readyAt + 1).job;
  assert.equal(replacement.id, pending.job.id);
  assert.ok(replacement.fence > pending.job.fence);
  assert.notEqual(replacement.leaseId, pending.job.leaseId);
  assert.throws(() => finishJob(data, a.workerId, pending.job.id,
    pending.job.leaseId, pending.job.fence, executeWork(spec), next.readyAt + 2), /Stale/);
  const finished = finishJob(data, b.workerId, replacement.id,
    replacement.leaseId, replacement.fence, executeWork(spec), next.readyAt + 2);
  assert.equal(finished.duplicate, false);
  assert.equal(listJobs(data)[0].state, "done");
  assert.equal(listJobs(data)[0].attempts, 2);
  assert.equal(workerCompletions(data), 1);

  changeInterlock(data, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => claimJob(data, b.workerId), /emergency/);
  const resolved = await reconcileCompletion({
    ...a, acknowledgement: "RESOLVE_WORKER_RECEIPT",
  });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.status, "stale");
  assert.equal(readCompletion(workerData, a), null);
  const outbox = JSON.parse(readFileSync(join(workerData, "completion-outbox.json"), "utf8"));
  assert.equal(outbox.resolutions.length, 1);
  assert.equal(outbox.resolutions[0].status, "stale");
  assert.equal(JSON.stringify(outbox).includes(a.token), false);
  assert.equal(workerCompletions(data), 1);
  assert.deepEqual(meshStatus(data).counts,
    { pending: 0, leased: 0, done: 1, dead: 0, cancelled: 0 });
});
