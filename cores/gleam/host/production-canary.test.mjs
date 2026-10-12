import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { join } from "node:path";
import { birth } from "./runtime.mjs";
import { serve } from "./cli.mjs";
import { provisionWorker, meshStatus, listWorkers, submitJob, listJobs } from "./mesh-state.mjs";
import { engageInterlock } from "./resilience-actions.mjs";
import { probeCanary, validateCanaryOptions } from "./production-canary.mjs";
import { recordCanaryEvidence, verifyCanaryEvidence } from "./canary-evidence.mjs";

const ADMIN = "ADMIN-" + "a".repeat(64);

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "eldritch-phase9-canary-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const identity = birth(directory).id;
  const scoped = provisionWorker(directory, "probe-worker");
  submitJob(directory, {
    type: "numeric_profile", samples: [1, 2, 3, 4],
  }, "phase9:nonmutating-sample");
  const previous = Object.fromEntries(
    ["ELDRITCH_NATIVE_DATA", "ELDRITCH_NATIVE_HOST",
      "ELDRITCH_NATIVE_PORT", "ELDRITCH_NATIVE_TOKEN", "PORT"]
      .map(key => [key, process.env[key]]),
  );
  Object.assign(process.env, {
    ELDRITCH_NATIVE_DATA: directory,
    ELDRITCH_NATIVE_HOST: "127.0.0.1",
    ELDRITCH_NATIVE_PORT: "0",
    ELDRITCH_NATIVE_TOKEN: ADMIN,
  });
  delete process.env.PORT;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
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
  return {
    directory, identity, workerId: "probe-worker",
    workerToken: scoped.token,
    url: "http://127.0.0.1:" + server.address().port + "/",
    expectedHost: "127.0.0.1",
    adminToken: ADMIN, allowLoopback: true,
  };
}

test("read-only canary verifies live loopback route/auth boundaries without changing queue", async t => {
  const f = await fixture(t);
  const before = listWorkers(f.directory);
  const jobBefore = listJobs(f.directory);
  const result = await probeCanary({
    ...f, expectedIdentity: f.identity,
  });
  assert.equal(result.passed, true);
  assert.equal(result.checksPassed, 8);
  assert.equal(result.checksTotal, 8);
  assert.equal(result.remoteRequests, 8);
  assert.equal(result.remoteMutations, 0);
  assert.equal(result.workerAuthorizationTested, true);
  assert.equal(result.realEndpointProbed, false);
  assert.deepEqual(result.checks.map(v => v.passed), new Array(8).fill(true));
  assert.deepEqual(listJobs(f.directory), jobBefore);
  assert.deepEqual(listWorkers(f.directory), before);
  assert.equal(meshStatus(f.directory).counts.pending, 1);
  assert.equal(JSON.stringify(result).includes(f.workerToken), false);
  assert.equal(JSON.stringify(result).includes(f.adminToken), false);
});

test("invalid admin secret or expected identity must fail canary without disclosing secrets", async t => {
  const f = await fixture(t);
  const badAdmin = await probeCanary({
    ...f, expectedIdentity: f.identity, adminToken: "z".repeat(64),
  });
  assert.equal(badAdmin.passed, false);
  assert.equal(badAdmin.checks.find(x => x.name === "authenticated-admin-status").passed, false);
  const wrongIdentity = await probeCanary({
    ...f, expectedIdentity: "eldritch-11111111-1111-1111-1111-111111111111",
  });
  assert.equal(wrongIdentity.passed, false);
  assert.equal(wrongIdentity.checks.find(x => x.name === "durable-identity").passed, false);
  assert.equal(JSON.stringify(wrongIdentity).includes(f.workerToken), false);
});

test("canary cannot mistake paused process liveness for readiness", async t => {
  const f = await fixture(t);
  engageInterlock(f.directory, "paused", "PAUSE_ELDRITCH");
  const result = await probeCanary({ ...f, expectedIdentity: f.identity });
  assert.equal(result.passed, false);
  assert.equal(result.checks.find(x => x.name === "public-health").passed, true);
  assert.equal(result.checks.find(x => x.name === "authenticated-readiness").passed, false);
  assert.equal(result.remoteMutations, 0);
});

test("worker token alone is insufficient to certify full coordinator access", async t => {
  const f = await fixture(t);
  const report = await probeCanary({
    url: f.url, expectedHost: f.expectedHost,
    expectedIdentity: f.identity, adminToken: f.adminToken,
    allowLoopback: true,
  });
  assert.equal(report.passed, false);
  assert.equal(report.checksPassed, 6);
  assert.equal(report.checksTotal, 6);
  assert.equal(report.workerAuthorizationTested, false);
});

test("URL and credential validation fail closed before network access", async () => {
  const base = {
    url: "https://eldritch.example.org/",
    expectedHost: "eldritch.example.org",
    expectedIdentity: "eldritch-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    adminToken: ADMIN,
  };
  let accessed = false;
  const never = async () => { accessed = true; throw Error("must not access network"); };
  for (const changes of [
    { url: "http://eldritch.example.org/" },
    { url: "https://127.0.0.1/", expectedHost: "127.0.0.1" },
    { url: "https://admin:pass@eldritch.example.org/" },
    { url: "https://eldritch.example.org/other" },
    { url: "https://eldritch.example.org/?token=x" },
    { expectedHost: "different.example.org" },
    { expectedIdentity: "unknown" },
    { adminToken: "short" },
    { workerId: "probe-worker" },
    { workerId: "probe-worker", workerToken: "bad-secret" },
  ]) {
    await assert.rejects(
      () => probeCanary({ ...base, ...changes, fetchImpl: never }),
      /token|host|credential|identity|origin|HTTPS|worker|URL|Local HTTP|publicly/i,
    );
  }
  assert.equal(accessed, false);
  assert.equal(validateCanaryOptions(base).target.local, false);
});

test("bounded canary detects oversized JSON and never reports injected secrets", async () => {
  const url = "https://eldritch.example.org/";
  const report = await probeCanary({
    url, expectedHost: "eldritch.example.org",
    expectedIdentity: "eldritch-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    adminToken: ADMIN,
    workerId: "probe-worker", workerToken: "b".repeat(64),
    fetchImpl: async (endpoint, init) => {
      assert.equal(init.redirect, "error");
      if (endpoint.endsWith("/health")) {
        return new Response("x".repeat(40_000), { status: 200 });
      }
      return new Response(JSON.stringify({ secret: ADMIN }), {
        status: endpoint.endsWith("/auth-check") ? 200 : 401,
      });
    },
  });
  assert.equal(report.passed, false);
  assert.equal(report.mockedTransport, true);
  assert.equal(report.realEndpointProbed, false);
  assert.equal(report.checks.find(x => x.name === "public-health").reason,
    "transport-or-response-validation-failed");
  assert.ok(!JSON.stringify(report).includes(ADMIN));
  assert.ok(!JSON.stringify(report).includes("b".repeat(64)));
  assert.equal(report.remoteRequests, 8);
});


test("private canary evidence omits arbitrary fields and detects later tampering", async t => {
  const f = await fixture(t);
  const evidenceDir = mkdtempSync(join(tmpdir(), "eldritch-canary-ledger-"));
  t.after(() => rmSync(evidenceDir, { recursive: true, force: true }));
  const report = await probeCanary({ ...f, expectedIdentity: f.identity });
  const maliciousExtras = {
    ...report,
    adminToken: f.adminToken,
    workerToken: f.workerToken,
    extra: "private sensitive text",
  };
  const append = recordCanaryEvidence(evidenceDir, maliciousExtras);
  assert.equal(append.recorded, true);
  assert.equal(append.passed, true);
  const verified = verifyCanaryEvidence(evidenceDir);
  assert.equal(verified.valid, true);
  assert.equal(verified.entries, 1);
  const path = join(evidenceDir, "canary-evidence.json");
  const data = readFileSync(path, "utf8");
  assert.ok(!data.includes(f.adminToken));
  assert.ok(!data.includes(f.workerToken));
  assert.ok(!data.includes("private sensitive text"));
  assert.equal(recordCanaryEvidence(evidenceDir, report).number, 2);
  const corrupted = JSON.parse(readFileSync(path, "utf8"));
  corrupted.entries[0].report.passed = false;
  writeFileSync(path, JSON.stringify(corrupted));
  assert.throws(() => verifyCanaryEvidence(evidenceDir), /chain integrity/);
  assert.throws(() => recordCanaryEvidence(evidenceDir, report), /chain integrity/);
});

test("evidence cannot be written into a public web root", async t => {
  const f = await fixture(t);
  const report = await probeCanary({ ...f, expectedIdentity: f.identity });
  assert.throws(() =>
    recordCanaryEvidence("/tmp/public_html/canary-data", report),
  /public web roots/);
});
