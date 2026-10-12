// Phase 9: manually invoked, READ-ONLY canary for one explicitly authorized
// ELDRITCH coordinator. Not an SSRF proxy or a generic URL scanner.
// Only fixed routes are visited, all responses are size/time bounded, and
// neither admin nor worker credentials are stored in the report.
import { performance } from "node:perf_hooks";
import { isIP } from "node:net";

const MAX_BYTES = 32 * 1024;
const TIMEOUT_MS = 4_000;
const WORKER = /^[a-z][a-z0-9-]{1,47}$/;
const HEX = /^[0-9a-f]{64}$/;
const IDENTITY = /^eldritch-[a-zA-Z0-9-]{10,128}$/;
const HOST = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/;

function validateTarget(urlString, expectedHost, allowLoopback) {
  if (typeof urlString !== "string" || urlString.length > 300 ||
      typeof expectedHost !== "string") {
    throw new Error("Set a bounded coordinator URL and exact expected host");
  }
  let url;
  try { url = new URL(urlString); }
  catch { throw new Error("Coordinator URL is invalid"); }
  if (url.username || url.password || url.search || url.hash ||
      url.pathname !== "/" || !HOST.test(url.hostname) ||
      expectedHost.toLowerCase() !== url.hostname.toLowerCase()) {
    throw new Error("Coordinator origin and independent expected-host must match exactly");
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (local) {
    if (!allowLoopback || url.protocol !== "http:") {
      throw new Error("Local HTTP is allowed only for an explicit loopback test");
    }
  } else {
    if (url.protocol !== "https:" || (url.port && url.port !== "443") ||
        isIP(url.hostname) || !url.hostname.includes(".") ||
        url.hostname.endsWith(".local") || url.hostname.endsWith(".internal") ||
        url.hostname.endsWith(".localhost") ||
        url.hostname.endsWith(".test") || url.hostname.endsWith(".invalid")) {
      throw new Error("Canary requires a publicly named HTTPS coordinator on port 443");
    }
  }
  return { origin: url.origin, hostname: url.hostname, local };
}

async function boundedJSON(response) {
  const declared = Number(response.headers?.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    throw new Error("Response too large");
  }
  let source = "";
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) throw new Error("Response too large");
        source += decoder.decode(value, { stream: true });
      }
      source += decoder.decode();
    } finally {
      // Close promptly even if a server streams forever.
      if (typeof reader.cancel === "function") {
        await reader.cancel().catch(() => {});
      }
    }
  } else {
    source = await response.text();
    if (Buffer.byteLength(source, "utf8") > MAX_BYTES) {
      throw new Error("Response too large");
    }
  }
  return JSON.parse(source);
}

function passed(name, record, predicate, expectedStatus = 200) {
  return {
    name, passed: record.status === expectedStatus &&
      (predicate ? predicate(record.body) : true),
    httpStatus: record.status,
    elapsedMs: record.elapsedMs,
    ...(record.reason ? { reason: record.reason } : {}),
  };
}

export function validateCanaryOptions({
  url, expectedHost, expectedIdentity,
  adminToken, workerId, workerToken, allowLoopback = false,
} = {}) {
  const target = validateTarget(url, expectedHost, allowLoopback);
  if (typeof adminToken !== "string" || adminToken.length < 64 ||
      adminToken.length > 256 || /\s/.test(adminToken)) {
    throw new Error("Canary admin credential must be a protected 64–256-character token");
  }
  if (typeof expectedIdentity !== "string" ||
      !IDENTITY.test(expectedIdentity)) {
    throw new Error("Supply the independently observed ELDRITCH identity");
  }
  if ((workerId === undefined) !== (workerToken === undefined) ||
      (workerId !== undefined && (!WORKER.test(workerId) ||
        typeof workerToken !== "string" || !HEX.test(workerToken)))) {
    throw new Error("Supply a valid dedicated worker ID and 64-hex worker token together");
  }
  return { target, expectedIdentity, hasWorker: workerId !== undefined };
}

export async function probeCanary({
  url, expectedHost, expectedIdentity, adminToken,
  workerId, workerToken, allowLoopback = false,
  fetchImpl = globalThis.fetch, now = Date.now(),
} = {}) {
  const validated = validateCanaryOptions({
    url, expectedHost, expectedIdentity, adminToken, workerId,
    workerToken, allowLoopback,
  });
  if (typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid canary transport or clock");
  }
  const origin = validated.target.origin;
  const admin = "Bearer " + adminToken;
  const worker = validated.hasWorker ? "Bearer " + workerToken : null;
  let requestCount = 0;
  const make = async (name, path, {
    method = "GET", authorization, headers = {}, body, parse = true,
  } = {}) => {
    const started = performance.now();
    requestCount++;
    try {
      const response = await fetchImpl(origin + path, {
        method,
        headers: {
          accept: "application/json",
          ...(authorization ? { authorization } : {}),
          ...headers,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      const status = response.status;
      let value = null;
      if (parse && status === 200) value = await boundedJSON(response);
      return { name, status, body: value,
        elapsedMs: Math.ceil(performance.now() - started) };
    } catch {
      // Intentionally do not report raw transport errors or request headers.
      return { name, status: null, body: null,
        elapsedMs: Math.ceil(performance.now() - started),
        reason: "transport-or-response-validation-failed" };
    }
  };

  // Fixed harmless requests only; no heartbeat, claim, task submission,
  // emergency stop, source mutation, approval or inference.
  const health = await make("public-health", "/health");
  const anonymous = await make("anonymous-admin-rejected", "/api/v1/ops/status", {
    parse: false,
  });
  const status = await make("authenticated-admin-status", "/api/v1/ops/status", {
    authorization: admin,
  });
  const ready = await make("authenticated-readiness", "/api/v1/ops/ready", {
    authorization: admin,
  });
  const organism = await make("durable-identity", "/api/v1/status", {
    authorization: admin,
  });
  const mesh = await make("read-only-mesh", "/api/v1/mesh/status", {
    authorization: admin,
  });
  const checks = [
    passed("public-health", health,
      body => body?.ok === true && body.service === "eldritch-native"),
    passed("anonymous-admin-rejected", anonymous, null, 401),
    passed("authenticated-admin-status", status,
      body => ["running", "paused", "emergency"].includes(body?.data?.mode)),
    passed("authenticated-readiness", ready,
      body => body?.ready === true && body?.mode === "running"),
    passed("durable-identity", organism,
      body => body?.data?.identity === expectedIdentity),
    passed("read-only-mesh", mesh,
      body => body?.data?.coordinator === "single-host-file-ledger" &&
        body?.data?.multiHostWriteSafe === false),
  ];
  if (validated.hasWorker) {
    const auth = await make("worker-auth-check",
      "/api/v1/mesh/auth-check", {
        method: "POST", authorization: worker,
        headers: { "x-eldritch-worker-id": workerId }, body: {},
      });
    const boundary = await make("worker-not-admin", "/api/v1/ops/status", {
      authorization: worker, parse: false,
    });
    checks.push(
      passed("worker-auth-check", auth,
        body => body?.data?.authenticated === true &&
          body?.data?.workerId === workerId &&
          body?.data?.role === "worker" && body?.data?.admin === false),
      passed("worker-not-admin", boundary, null, 401),
    );
  }
  return {
    schema: 1,
    phase: 9,
    measuredAt: now,
    targetHost: validated.target.hostname,
    transport: validated.target.local ? "explicit-loopback-http-test" : "https",
    checks,
    passed: validated.hasWorker && checks.every(x => x.passed),
    checksPassed: checks.filter(x => x.passed).length,
    checksTotal: checks.length,
    remoteRequests: requestCount,
    remoteMutations: 0,
    workerAuthorizationTested: validated.hasWorker,
    realEndpointProbed: !validated.target.local && fetchImpl === globalThis.fetch,
    mockedTransport: fetchImpl !== globalThis.fetch,
    productionDeploymentValidated: false,
    note: "An observed HTTPS canary does not prove durable hosting, correct cron, provider outages or full production readiness.",
  };
}
