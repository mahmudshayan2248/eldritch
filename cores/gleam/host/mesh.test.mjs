import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth, backup } from "./runtime.mjs";
import { executeWork, validateWork, verifyResult } from "./mesh-work.mjs";
import {
  provisionWorker, disableWorker, workerAuth, listWorkers, submitJob, claimJob,
  heartbeatWorker, renewLease, finishJob, failJob, sweepExpired, listJobs,
  cancelJob, meshStatus, auditEntries,
} from "./mesh-state.mjs";
import { withExclusive } from "./store.mjs";
import { localWorkOnce } from "./mesh-local.mjs";

const T = 1_800_000_000_000;
const textJob = { type: "text_analysis", text: "ELDRITCH learns words. Words repeat!" };
test("lease expiry and exponential retry deadlines enforce exact boundaries", t => {
  const dir = fixture(t);
  provisionWorker(dir, "worker-one", T);
  submitJob(dir, textJob, "exact-boundaries", T);
  let now = T;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const lease = claimJob(dir, "worker-one", now).job;
    assert.ok(lease);
    assert.equal(sweepExpired(dir, lease.expiresAt - 1).expired, 0);
    assert.throws(() => renewLease(dir, "worker-one", lease.id,
      lease.leaseId, lease.fence, lease.expiresAt), /Stale/);
    assert.equal(sweepExpired(dir, lease.expiresAt).expired, 1);
    const job = listJobs(dir)[0];
    if (attempt < 3) {
      assert.equal(job.readyAt, lease.expiresAt + 2 ** attempt * 1000);
      assert.equal(claimJob(dir, "worker-one", job.readyAt - 1).job, null);
      now = job.readyAt;
    } else {
      assert.equal(job.state, "dead");
      assert.equal(job.readyAt, null);
      assert.equal(claimJob(dir, "worker-one", lease.expiresAt + 999999).job, null);
    }
  }
});

test("queue diagnostics report delay age and bounded remaining capacity without payloads", t => {
  const dir = fixture(t);
  provisionWorker(dir, "worker-one", T);
  submitJob(dir, textJob, "metrics:one", T);
  submitJob(dir, textJob, "metrics:two", T);
  const lease = claimJob(dir, "worker-one", T).job;
  failJob(dir, "worker-one", lease.id, lease.leaseId, lease.fence, "retry", T + 10);
  const report = meshStatus(dir, T + 11).diagnostics;
  assert.equal(report.readyJobs, 1);
  assert.equal(report.delayedRetries, 1);
  assert.equal(report.oldestPendingAgeMs, 11);
  assert.equal(report.queueSlotsRemaining, 254);
  assert.equal(report.archiveSlotsRemaining, 16);
  assert.ok(!JSON.stringify(report).includes(textJob.text));
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-mesh-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}

test("work contracts reject arbitrary commands, malformed text and unbounded numbers", () => {
  assert.throws(() => validateWork({ type: "shell", command: "pwd" }), /Unsupported/);
  assert.throws(() => validateWork({ type: "text_analysis", text: "x", script: "eval" }),
    /fields/);
  assert.throws(() => validateWork({ type: "text_analysis", text: "x".repeat(4097) }),
    /4096/);
  assert.throws(() => validateWork({ type: "numeric_profile", samples: [2, Infinity] }),
    /bounded/);
  assert.throws(() => validateWork({ type: "numeric_profile", samples: [5] }),
    /bounded/);
  const a = executeWork(textJob);
  assert.deepEqual(executeWork(textJob), a);
  assert.equal(a.wordCount, 5);
  assert.equal(a.uniqueWords, 4);
  assert.equal(a.type, "text_analysis");
  assert.deepEqual(verifyResult(textJob, a), a);
  assert.throws(() => verifyResult(textJob, { ...a, wordCount: 999 }), /verification/);
  const numeric = executeWork({ type: "numeric_profile", samples: [2, 4, 6] });
  assert.equal(numeric.mean, 4);
  assert.equal(numeric.variance, 2.666667);
});

test("workers receive unique scoped secrets; unauthorized and disabled workers cannot claim", (t) => {
  const dir = fixture(t);
  const issued = provisionWorker(dir, "mac-mini-01", T);
  assert.match(issued.token, /^[0-9a-f]{64}$/);
  assert.equal(workerAuth(dir, "mac-mini-01", issued.token), true);
  assert.equal(workerAuth(dir, "mac-mini-01", "f".repeat(64)), false);
  assert.equal(workerAuth(dir, "unknown", issued.token), false);
  assert.ok(!JSON.stringify(listWorkers(dir, T)).includes(issued.token));
  assert.ok(!readFileSync(join(dir, "mesh-state.json"), "utf8").includes(issued.token));
  assert.throws(() => provisionWorker(dir, "mac-mini-01", T), /exists/i);
  assert.throws(() => provisionWorker(dir, "../../etc", T), /Worker IDs/);
  assert.equal(meshStatus(dir, T).workersOnline, 0);
  heartbeatWorker(dir, "mac-mini-01", T);
  assert.equal(meshStatus(dir, T).workersOnline, 1);
  assert.equal(meshStatus(dir, T + 91_000).workersOnline, 0);
  disableWorker(dir, "mac-mini-01", T + 1);
  assert.equal(workerAuth(dir, "mac-mini-01", issued.token), false);
  assert.throws(() => claimJob(dir, "mac-mini-01", T + 1), /disabled/);
});

test("idempotent enqueue, fenced exclusive lease, duplicate completion and verified result", (t) => {
  const dir = fixture(t);
  const w1 = provisionWorker(dir, "worker-one", T);
  provisionWorker(dir, "worker-two", T);
  const first = submitJob(dir, textJob, "demo:item-001", T);
  assert.equal(first.duplicate, false);
  assert.equal(submitJob(dir, textJob, "demo:item-001", T).duplicate, true);
  assert.throws(() => submitJob(dir,
    { type: "text_analysis", text: "different" }, "demo:item-001", T),
  /different content/);
  const claimed = claimJob(dir, "worker-one", T + 5).job;
  assert.ok(claimed.leaseId);
  const repeatedClaim = claimJob(dir, "worker-one", T + 6).job;
  assert.deepEqual(repeatedClaim, { ...claimed, retry: true });
  assert.equal(listJobs(dir)[0].attempts, 1);
  assert.equal(claimJob(dir, "worker-two", T + 10).job, null);
  assert.equal(claimed.fence, 1);
  const correct = executeWork(claimed.spec);
  assert.throws(() => finishJob(dir, "worker-one", claimed.id,
    claimed.leaseId, claimed.fence, { type: "fake" }, T + 20), /verification/);
  assert.equal(finishJob(dir, "worker-one", claimed.id,
    claimed.leaseId, claimed.fence, correct, T + 21).duplicate, false);
  assert.equal(finishJob(dir, "worker-one", claimed.id,
    claimed.leaseId, claimed.fence, correct, T + 22).duplicate, true);
  assert.equal(listJobs(dir)[0].state, "done");
  assert.equal(listWorkers(dir, T + 23)[0].registeredJobs, 1);
  assert.equal(meshStatus(dir, T + 23).counts.done, 1);
  assert.ok(auditEntries(dir).some(a => a.action === "complete"));
  assert.equal(workerAuth(dir, "worker-one", w1.token), true);
});

test("offline lease expiry, retry backoff, fencing and max-attempt dead-letter", (t) => {
  const dir = fixture(t);
  provisionWorker(dir, "mac-mini", T);
  provisionWorker(dir, "host-worker", T);
  submitJob(dir, textJob, "retry-001", T);
  const one = claimJob(dir, "mac-mini", T).job;
  assert.equal(meshStatus(dir, T + 60_000).leasesExpiredPendingSweep, 1);
  assert.equal(sweepExpired(dir, T + 60_000).expired, 1);
  assert.equal(meshStatus(dir, T + 60_000).counts.pending, 1);
  assert.equal(claimJob(dir, "host-worker", T + 61_999).job, null);
  const two = claimJob(dir, "host-worker", T + 62_000).job;
  assert.ok(two.fence > one.fence);
  assert.throws(() => finishJob(dir, "mac-mini", one.id, one.leaseId,
    one.fence, executeWork(one.spec), T + 62_001), /Stale/);
  assert.throws(() => renewLease(dir, "mac-mini", one.id,
    one.leaseId, one.fence, T + 62_001), /Stale/);
  assert.equal(sweepExpired(dir, T + 122_000).expired, 1);
  const three = claimJob(dir, "mac-mini", T + 126_000).job;
  assert.equal(three.fence, 5);
  assert.equal(sweepExpired(dir, T + 186_000).expired, 1);
  assert.equal(meshStatus(dir, T + 186_000).counts.dead, 1);
  assert.equal(claimJob(dir, "host-worker", T + 500_000).job, null);
  assert.equal(listJobs(dir)[0].attempts, 3);
});

test("explicit failure, lease renewal and operator cancellation", (t) => {
  const dir = fixture(t);
  provisionWorker(dir, "mac-mini", T);
  const a = submitJob(dir, textJob, "item-a", T).job;
  let claim = claimJob(dir, "mac-mini", T).job;
  assert.equal(claim.id, a.id);
  const renewed = renewLease(dir, "mac-mini", claim.id, claim.leaseId, claim.fence,
    T + 30_000);
  assert.equal(renewed.expiresAt, T + 90_000);
  assert.equal(sweepExpired(dir, T + 60_000).expired, 0);
  const failed = failJob(dir, "mac-mini", claim.id, claim.leaseId, claim.fence,
    "deliberate-error", T + 61_000);
  assert.equal(failed.job.state, "pending");
  assert.equal(claimJob(dir, "mac-mini", T + 62_999).job, null);
  claim = claimJob(dir, "mac-mini", T + 63_000).job;
  assert.ok(claim);
  assert.equal(cancelJob(dir, claim.id, T + 64_000).state, "cancelled");
  assert.throws(() => finishJob(dir, "mac-mini", claim.id,
    claim.leaseId, claim.fence, executeWork(claim.spec), T + 64_001), /Stale/);
  assert.equal(meshStatus(dir).counts.cancelled, 1);
});

test("disabling an active worker immediately invalidates its receipt", (t) => {
  const dir = fixture(t);
  const w = provisionWorker(dir, "worker-old", T);
  provisionWorker(dir, "worker-new", T);
  submitJob(dir, { type: "numeric_profile", samples: [1, 2, 3] }, "numbers:1", T);
  const claim = claimJob(dir, "worker-old", T + 1).job;
  assert.equal(disableWorker(dir, "worker-old", T + 2).revoked, 1);
  assert.equal(workerAuth(dir, "worker-old", w.token), false);
  assert.equal(claimJob(dir, "worker-new", T + 2001).job, null);
  const newLease = claimJob(dir, "worker-new", T + 2002).job;
  assert.ok(newLease.fence > claim.fence);
  assert.equal(finishJob(dir, "worker-new", newLease.id,
    newLease.leaseId, newLease.fence,
    executeWork(newLease.spec), T + 2003).job.state, "done");
});

test("lock rejects competing writers and tampered audit fails closed", (t) => {
  const dir = fixture(t);
  withExclusive(dir, () => {
    assert.throws(() => provisionWorker(dir, "worker-lock", T), /lock/i);
  });
  provisionWorker(dir, "worker-normal", T);
  const file = join(dir, "mesh-state.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.audit[0].action = "forged-claim";
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => meshStatus(dir, T), /audit chain/i);
  assert.throws(() => submitJob(dir, textJob, "tampered", T), /audit chain/i);
});

test("backups contain durable coordinator queue but never plaintext worker tokens", (t) => {
  const dir = fixture(t);
  const target = mkdtempSync(join(tmpdir(), "eldritch-mesh-backup-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const worker = provisionWorker(dir, "backup-worker", T);
  submitJob(dir, textJob, "backup-demo", T);
  backup(target, dir);
  assert.ok(existsSync(join(target, "mesh-state.json")));
  assert.equal(meshStatus(target, T).counts.pending, 1);
  assert.equal(workerAuth(target, "backup-worker", worker.token), true);
  assert.ok(!readFileSync(join(target, "mesh-state.json"), "utf8").includes(worker.token));
});


test("cron-local fallback finishes pending work after a remote node disappears", (t) => {
  const dir = fixture(t);
  provisionWorker(dir, "mac-mini", T);
  provisionWorker(dir, "host-local", T);
  const created = submitJob(dir, textJob, "local-fallback", T).job;
  const original = claimJob(dir, "mac-mini", T + 1).job;
  assert.equal(original.id, created.id);
  assert.equal(sweepExpired(dir, T + 60_001).expired, 1);
  const result = localWorkOnce(dir, "host-local", T + 62_001);
  assert.equal(result.claimed, true);
  assert.equal(result.completed, true);
  assert.equal(listJobs(dir)[0].state, "done");
  assert.equal(listJobs(dir)[0].attempts, 2);
  assert.equal(localWorkOnce(dir, "host-local", T + 62_002).claimed, false);
  assert.throws(() => finishJob(dir, "mac-mini", original.id,
    original.leaseId, original.fence, executeWork(original.spec), T + 62_003),
    /Stale/);
});
