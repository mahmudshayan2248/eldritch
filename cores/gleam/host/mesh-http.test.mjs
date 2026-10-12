import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { serve } from "./cli.mjs";
import { workOnce } from "./worker.mjs";
import { provisionWorker, submitJob, meshStatus, listJobs } from "./mesh-state.mjs";
import { birth } from "./runtime.mjs";

test("real loopback HTTP enforces scoped tokens; remote worker finishes fenced job", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "eldritch-mesh-http-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  birth(directory);
  const issued = provisionWorker(directory, "mac-mini", Date.now());
  submitJob(directory,
    { type: "text_analysis", text: "Satellite solar events are observed from Earth." },
    "integration:solar", Date.now());
  const snapshot = {
    data: process.env.ELDRITCH_NATIVE_DATA,
    port: process.env.ELDRITCH_NATIVE_PORT,
    host: process.env.ELDRITCH_NATIVE_HOST,
    token: process.env.ELDRITCH_NATIVE_TOKEN,
    providerPort: process.env.PORT,
  };
  process.env.ELDRITCH_NATIVE_DATA = directory;
  process.env.ELDRITCH_NATIVE_PORT = "0";
  delete process.env.PORT;
  process.env.ELDRITCH_NATIVE_HOST = "127.0.0.1";
  process.env.ELDRITCH_NATIVE_TOKEN = "separate-admin-control-plane-token-with-64-characters-0000000000000";
  t.after(() => {
    const restore = (name, value) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    restore("ELDRITCH_NATIVE_DATA", snapshot.data);
    restore("ELDRITCH_NATIVE_PORT", snapshot.port);
    restore("ELDRITCH_NATIVE_HOST", snapshot.host);
    restore("ELDRITCH_NATIVE_TOKEN", snapshot.token);
    restore("PORT", snapshot.providerPort);
  });
  const server = serve();
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const path = "/api/v1/mesh/status";
  const unauthorized = await fetch(url + path);
  assert.equal(unauthorized.status, 401);
  const scopedDenied = await fetch(url + path, {
    headers: { authorization: "Bearer " + issued.token },
  });
  assert.equal(scopedDenied.status, 401);
  const admin = await fetch(url + path, {
    headers: { authorization: "Bearer " + process.env.ELDRITCH_NATIVE_TOKEN },
  });
  assert.equal(admin.status, 200);
  const adminData = await admin.json();
  assert.equal(adminData.data.counts.pending, 1);

  const absentWorker = await fetch(url + "/api/v1/mesh/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(absentWorker.status, 401);
  const task = await workOnce({
    url, workerId: "mac-mini", token: issued.token,
  });
  assert.equal(task.claimed, true);
  assert.equal(task.completed, true);
  assert.equal(meshStatus(directory).counts.done, 1);
  assert.equal(listJobs(directory)[0].result.type, "text_analysis");

  const idle = await workOnce({ url, workerId: "mac-mini", token: issued.token });
  assert.equal(idle.claimed, false);
  assert.equal(meshStatus(directory).counts.done, 1);

  const unallowedRoute = await fetch(url + "/api/v1/mesh/provision", {
    method: "POST",
    headers: {
      "authorization": "Bearer " + issued.token,
      "x-eldritch-worker-id": "mac-mini",
    },
  });
  assert.equal(unallowedRoute.status, 401);
});

test("worker agent requires HTTPS except for local loopback", async () => {
  await assert.rejects(
    () => workOnce({
      url: "http://public.example.com",
      workerId: "mac-mini", token: "a".repeat(64),
      fetchImpl() { throw Error("fetch should never run"); },
    }),
    /HTTPS/i,
  );
  await assert.rejects(
    () => workOnce({
      url: "https://admin:pass@public.example.com/",
      workerId: "mac-mini", token: "a".repeat(64),
      fetchImpl() { throw Error("fetch should never run"); },
    }),
    /HTTPS/i,
  );
});
