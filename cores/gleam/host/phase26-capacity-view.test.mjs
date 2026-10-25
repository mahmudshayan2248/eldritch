import test from "node:test";
import assert from "node:assert/strict";
import { capacityView } from "./phase26-capacity-view.mjs";

const now = 100000;
const report = () => ({
  schema: 1, readOnly: true, at: now - 1000,
  telemetryTrust: "authenticated-worker-self-report-not-hardware-attestation",
  workers: [{ id: "worker-1", online: true, enabled: true, occupied: false,
    capacityStatus: "capacity-available", telemetryAgeMs: 1000,
    telemetrySource: "authenticated-worker-self-report",
    loadPerCoreMilli: 700, freeMemoryMiB: 2048 }],
  readyQueue: { jobs: [{ id: "job-1", type: "hash", status: "ready-to-claim",
    compatibleWorkers: 1, capacityAvailable: 1 }] },
});
test("projects existing telemetry without authorizing assignments", () => {
  const view = capacityView(report(), now);
  assert.equal(view.status, "available");
  assert.equal(view.workers[0].loadPerCoreMilli, 700);
  assert.equal(view.jobs[0].assignment, null);
  assert.equal(view.jobs[0].requiresCoordinatorAuthorization, true);
  assert.equal(view.automaticDispatch, false);
});
test("rejects stale and future-dated snapshots", () => {
  assert.equal(capacityView({ ...report(), at: now - 90001 }, now).status, "unavailable");
  assert.equal(capacityView({ ...report(), at: now + 1 }, now).status, "unavailable");
});
test("rejects malformed and non-read-only input", () => {
  assert.equal(capacityView(null, now).status, "unavailable");
  assert.equal(capacityView({ ...report(), readOnly: false }, now).status, "unavailable");
  assert.equal(capacityView({ ...report(), readyQueue: null }, now).status, "unavailable");
});
test("bounds workers and jobs", () => {
  const data = report();
  data.workers = Array.from({ length: 50 }, (_, i) => ({ ...data.workers[0], id: "w" + i }));
  data.readyQueue.jobs = Array.from({ length: 100 }, (_, i) => ({ ...data.readyQueue.jobs[0], id: "j" + i }));
  const view = capacityView(data, now);
  assert.equal(view.workers.length, 16);
  assert.equal(view.jobs.length, 64);
});
