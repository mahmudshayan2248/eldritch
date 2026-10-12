import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth } from "./runtime.mjs";
import { serve } from "./cli.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import { resumeInterlock } from "./resilience-actions.mjs";
import { provisionWorker, submitJob, listJobs } from "./mesh-state.mjs";

test("authenticated HTTP emergency stop disables work but keeps diagnostics available", async t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-ops-http-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  const worker = provisionWorker(dir, "remote-worker");
  submitJob(dir, { type: "numeric_profile", samples: [1, 3, 5] }, "remote-01");
  const old = {
    ELDRITCH_NATIVE_DATA: process.env.ELDRITCH_NATIVE_DATA,
    ELDRITCH_NATIVE_HOST: process.env.ELDRITCH_NATIVE_HOST,
    ELDRITCH_NATIVE_PORT: process.env.ELDRITCH_NATIVE_PORT,
    ELDRITCH_NATIVE_TOKEN: process.env.ELDRITCH_NATIVE_TOKEN,
    PORT: process.env.PORT,
  };
  process.env.ELDRITCH_NATIVE_DATA = dir;
  process.env.ELDRITCH_NATIVE_HOST = "127.0.0.1";
  process.env.ELDRITCH_NATIVE_PORT = "0";
  process.env.ELDRITCH_NATIVE_TOKEN = "ADMIN-" + "a".repeat(64);
  delete process.env.PORT;
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const server = serve();
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const admin = {
    authorization: "Bearer " + process.env.ELDRITCH_NATIVE_TOKEN,
    "content-type": "application/json",
  };
  const alive = await fetch(url + "/health");
  assert.equal(alive.status, 200);
  const unauthenticated = await fetch(url + "/api/v1/ops/status");
  assert.equal(unauthenticated.status, 401);
  const workerDenied = await fetch(url + "/api/v1/ops/status", {
    headers: { authorization: "Bearer " + worker.token },
  });
  assert.equal(workerDenied.status, 401);
  const stopDenied = await fetch(url + "/api/v1/ops/stop", {
    method: "POST", headers: admin,
    body: JSON.stringify({ mode: "emergency", acknowledgement: "NO" }),
  });
  assert.equal(stopDenied.status, 400);
  assert.equal(interlockStatus(dir).mode, "running");
  const stopped = await fetch(url + "/api/v1/ops/stop", {
    method: "POST", headers: admin,
    body: JSON.stringify({
      mode: "emergency", acknowledgement: "EMERGENCY_STOP_ELDRITCH",
    }),
  });
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).data.state.mode, "emergency");
  const ready = await fetch(url + "/api/v1/ops/ready", { headers: admin });
  assert.equal(ready.status, 503);
  assert.equal((await ready.json()).ready, false);
  const health = await fetch(url + "/health");
  assert.equal(health.status, 200);
  const refused = await fetch(url + "/api/v1/events", {
    method: "POST", headers: admin,
    body: JSON.stringify({ kind: "discovery", magnitude: 1 }),
  });
  assert.equal(refused.status, 423);
  const claim = await fetch(url + "/api/v1/mesh/claim", {
    method: "POST",
    headers: {
      authorization: "Bearer " + worker.token,
      "x-eldritch-worker-id": "remote-worker",
      "content-type": "application/json",
    },
    body: "{}",
  });
  assert.equal(claim.status, 423);
  const state = await fetch(url + "/api/v1/ops/doctor", { headers: admin });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).data.mode, "emergency");
  assert.equal(listJobs(dir)[0].state, "pending");
  // There is deliberately NO remote resume route.
  const remoteResume = await fetch(url + "/api/v1/ops/resume", {
    method: "POST", headers: admin,
    body: JSON.stringify({ acknowledgement: "RESUME_ELDRITCH" }),
  });
  assert.equal(remoteResume.status, 404);
  assert.equal(resumeInterlock(dir, "RESUME_ELDRITCH").state.mode, "running");
  const recovered = await fetch(url + "/api/v1/ops/ready", { headers: admin });
  assert.equal(recovered.status, 200);
});
