// Private Node entrypoint for the Gleam core (port adapter, not the brain).
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  birth, status, events, tick, recordSignal, evolve, backup,
} from "./runtime.mjs";
import { cycle } from "./cycle.mjs";
import { listSources, registerSource, setSourceEnabled } from "./perception.mjs";
import { dataDirectory } from "./store.mjs";
import { listRecords, findRecords, memoryStats } from "./memory.mjs";
import { exportFile, importFile } from "./replication.mjs";
import * as behavior from "./behavior-runtime.mjs";
import * as laboratory from "./evolution-control.mjs";
import * as mesh from "./mesh-state.mjs";
import { runLocalWorkerBenchmark } from "./phase24-local-benchmark.mjs";
import { commandCenterSnapshot, commandCenterModule } from "./phase25-console.mjs";
import { inspectMeshHealth } from "./mesh-health.mjs";
import { readMeshHealthHistory, recordMeshHealth } from "./mesh-health-history.mjs";
import * as intelligence from "./intelligence-control.mjs";
import { localWorkOnce } from "./mesh-local.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { persistenceStatus, preparePersistence, verifyPersistence } from "./deployment-persistence.mjs";
import { verifyRelease } from "./release-manifest.mjs";
import { probeCanary } from "./production-canary.mjs";
import { recordCanaryEvidence, verifyCanaryEvidence } from "./canary-evidence.mjs";
import { restoreDrill } from "./restore-drill.mjs";
import { interlockStatus, interlockAudit, archiveResilienceAudit, resilienceArchives } from "./resilience-state.mjs";
import { engageInterlock, resumeInterlock } from "./resilience-actions.mjs";
import { doctor, hostingPreflight } from "./resilience-doctor.mjs";
import { metricsStatus, recordCycle } from "./operational-metrics.mjs";
import { readFileSync, statSync } from "node:fs";
import { deliverEvents, deliveryStatus, archiveDeliveries, inspectDeliveryArchives } from "./event-delivery.mjs";
import { dispatchBehaviorEvent, subscriptionStatus, replaySubscriptionDeadLetter } from "./event-subscriptions.mjs";
import { rebuildMemoryIndex, memoryIndexStatus, retrieveMemory } from "./memory-index.mjs";
import { inspectJournalCheckpoints, planJournalCompaction, archiveJournal } from "./journal-checkpoints.mjs";
import {
  journalIndexStatus, verifyJournalRangeIndex, buildJournalRangeIndex,
  readIndexedHotRange, readIndexedArchivedRange, readIndexedLogicalRange,
} from "./journal-range-index.mjs";
import { inspectOrganismCheckpoint, createOrganismCheckpoint } from "./organism-checkpoint.mjs";
import {
  physicalArchiveStatus, materializePhysicalArchive, readPhysicalArchivedRange,
  verifyPhysicalArchive,
} from "./journal-physical-archive.mjs";

async function operationalCycle(directory = dataDirectory()) {
  const safety = interlockStatus(directory);
  if (!safety.workAllowed) return {
    skipped: true, reason: "operator-" + safety.mode,
    safetyRevision: safety.revision,
  };
  const started = Date.now();
  try {
    const observed = await cycle({ directory });
    const queued = behavior.schedule(directory);
    const approvedBudget = laboratory.activeConfig(directory).genome.attentionBudget;
    const executed = behavior.execute(directory, approvedBudget);
    const work = Number(observed.heartbeat.due) + observed.sourcesDue +
      queued.created + executed.executed;
    if (work > 0) recordCycle(directory, {
      ok: true, sources: observed.sourcesDue, planned: queued.created,
      executed: executed.executed,
      durationMs: Math.min(600_000, Date.now() - started),
    });
    return { observed, queued, executed, evolutionRevision:
      laboratory.activeConfig(directory).revision };
  } catch (error) {
    // Do not continuously write failures every five seconds while stopped.
    if (interlockStatus(directory).workAllowed) {
      recordCycle(directory, {
        ok: false, durationMs: Math.min(600_000, Date.now() - started),
      });
    }
    throw error;
  }
}

function output(value) {
  console.log(JSON.stringify(value, null, 2));
}

function verify(token, supplied) {
  if (!token || token.length < 32 || typeof supplied !== "string") return false;
  const expected = Buffer.from("Bearer " + token, "utf8");
  const actual = Buffer.from(supplied, "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function respond(response, code, value) {
  const content = JSON.stringify(value);
  response.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(content),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(content);
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw) > 8192) {
        reject(new Error("Request body exceeds limit"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); }
      catch { reject(new Error("Malformed JSON")); }
    });
    request.on("error", reject);
  });
}

export function serve() {
  const bind = process.env.ELDRITCH_NATIVE_HOST || "127.0.0.1";
  const webMode = process.env.ELDRITCH_NATIVE_WEB_MODE === "1";
  const loopback = ["127.0.0.1", "::1", "localhost"].includes(bind);
  if (!loopback && !(webMode && bind === "0.0.0.0")) {
    throw new Error("External binding requires explicit managed-web mode");
  }
  const port = Number(process.env.PORT || process.env.ELDRITCH_NATIVE_PORT || 8766);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535 ||
      (port === 0 && !loopback)) {
    throw new Error("Invalid control-plane port");
  }
  const token = process.env.ELDRITCH_NATIVE_TOKEN || "";
  // Process-local browser session. It is separate from both the admin bearer
  // and authenticated workers, and disappears when the server stops.
  const consoleSession = loopback ? randomBytes(32).toString("hex") : null;
  const consoleCookieName = "eldritch_local_console";
  const isLocalHost = (request) => {
    if (!loopback || typeof request.headers.host !== "string") return false;
    const address = server.address();
    const actualPort = address && typeof address === "object" ? address.port : port;
    const valid = new Set([
      "127.0.0.1:" + actualPort,
      "localhost:" + actualPort,
      "[::1]:" + actualPort,
    ]);
    return valid.has(request.headers.host.toLowerCase());
  };
  const hasConsoleCookie = (request) => {
    if (!isLocalHost(request) || !consoleSession) return false;
    const cookies = typeof request.headers.cookie === "string" ?
      request.headers.cookie.split(";") : [];
    const cookie = cookies.map(item => item.trim()).find(item =>
      item.startsWith(consoleCookieName + "="));
    if (!cookie) return false;
    const supplied = cookie.slice(consoleCookieName.length + 1);
    if (!/^[0-9a-f]{64}$/.test(supplied)) return false;
    return timingSafeEqual(Buffer.from(consoleSession, "hex"),
      Buffer.from(supplied, "hex"));
  };
  const allowedConsolePost = request => {
    const origin = request.headers.origin;
    const expected = "http://" + request.headers.host;
    return typeof origin === "string" && origin === expected &&
      (!request.headers["sec-fetch-site"] ||
       request.headers["sec-fetch-site"] === "same-origin");
  };
  if (!loopback && token.length < 32) {
    throw new Error("Managed web mode requires a strong control-plane token");
  }
  birth();
  if (!loopback) {
    const readiness = hostingPreflight(dataDirectory());
    if (!readiness.passed) {
      throw Error("Hosted preflight failed; private storage, TLS, credentials and single-writer attestations required");
    }
  }
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      // Worker credentials have a separate, strictly scoped authorization path.
      const workerRoutes = new Set([
        "/api/v1/mesh/heartbeat", "/api/v1/mesh/claim",
        "/api/v1/mesh/renew", "/api/v1/mesh/complete", "/api/v1/mesh/fail",
        "/api/v1/mesh/auth-check",
        "/api/v1/mesh/receipt-status",
      ]);
      if (workerRoutes.has(url.pathname)) {
        if (request.method !== "POST") {
          return respond(response, 405, { error: "POST required" });
        }
        const authorization = request.headers.authorization;
        const workerId = request.headers["x-eldritch-worker-id"];
        const match = typeof authorization === "string"
          ? /^Bearer ([a-f0-9]{64})$/.exec(authorization) : null;
        if (typeof workerId !== "string" || !match ||
            !mesh.workerAuth(dataDirectory(), workerId, match[1])) {
          return respond(response, 401, { error: "Worker authentication required" });
        }
        const body = await parseBody(request);
        const directory = dataDirectory();
        if (url.pathname.endsWith("/receipt-status")) {
          return respond(response, 200, { data: mesh.inspectReceipt(directory, workerId,
            body.jobId, body.leaseId, body.fence) });
        }
        if (url.pathname.endsWith("/auth-check")) {
          // Auth check is intentionally READ-ONLY and does not claim work,
          // update heartbeat timestamps, or expose credential hashes.
          return respond(response, 200, {
            data: { workerId, authenticated: true, role: "worker", admin: false },
          });
        }
        if (url.pathname.endsWith("/heartbeat")) {
          // An authenticated worker may update only its own bounded capacity
          // hints; arbitrary body keys and telemetry-bearing admin routes fail.
          if (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).some(key => key !== "telemetry")) {
            throw Error("Heartbeat permits only an optional telemetry object");
          }
          return respond(response, 200, {
            data: mesh.heartbeatWorker(directory, workerId,
              Date.now(), body.telemetry),
          });
        }
        if (url.pathname.endsWith("/claim")) {
          return respond(response, 200, {
            data: mesh.claimJob(directory, workerId),
          });
        }
        if (url.pathname.endsWith("/renew")) {
          return respond(response, 200, {
            data: mesh.renewLease(directory, workerId,
              body.jobId, body.leaseId, body.fence),
          });
        }
        if (url.pathname.endsWith("/complete")) {
          return respond(response, 200, {
            data: mesh.finishJob(directory, workerId,
              body.jobId, body.leaseId, body.fence, body.result),
          });
        }
        return respond(response, 200, {
          data: mesh.failJob(directory, workerId,
            body.jobId, body.leaseId, body.fence, body.reason),
        });
      }
      // Phase 25: local-only static UI. It never contains bearer tokens or
      // reads persistent state until the user authenticates to the API.
      if (request.method === "GET" &&
          (url.pathname === "/" || url.pathname === "/console")) {
        if (!isLocalHost(request)) return respond(response, 404,
          { error: "Local UI only" });
        const html = readFileSync(new URL("./ui/command-center.html", import.meta.url), "utf8");
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-length": Buffer.byteLength(html),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-frame-options": "DENY",
          "set-cookie": consoleCookieName + "=" + consoleSession +
            "; Path=/; HttpOnly; SameSite=Strict",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        return response.end(html);
      }
      if (url.pathname === "/health" && request.method === "GET") {
        return respond(response, 200, { ok: true, service: "eldritch-native" });
      }
      const validBearer = verify(token, request.headers.authorization);
      const consoleEndpoint = url.pathname.startsWith("/api/v1/console/");
      const browserSession = consoleEndpoint && hasConsoleCookie(request);
      // Browser cookies authorize ONLY local, allowlisted dashboard endpoints;
      // every preexisting /api/v1/ops, /mesh, /search, etc. route still requires
      // the original bearer. A cross-origin POST is rejected before any write.
      if (!validBearer && !browserSession) {
        return respond(response, 401, { error: "Valid bearer or local dashboard session required" });
      }
      if (browserSession && !validBearer && request.method === "POST" &&
          !allowedConsolePost(request)) {
        return respond(response, 403, { error: "Same-origin console action required" });
      }
      // Authorization has been verified above before any console reads.
      if (url.pathname === "/api/v1/console/snapshot" &&
          request.method === "GET") {
        const scope = url.searchParams.get("scope") || "full";
        return respond(response, 200, {
          data: commandCenterSnapshot(dataDirectory(), scope),
        });
      }
      if (url.pathname === "/api/v1/console/module" &&
          request.method === "GET") {
        // Validated, read-only, and same bearer gate as the full snapshot.
        return respond(response, 200, {
          data: commandCenterModule(dataDirectory(),
            url.searchParams.get("name")),
        });
      }
      if (url.pathname === "/api/v1/console/search" &&
          request.method === "GET") {
        const query = url.searchParams.get("q") || "";
        if (query.length > 120) throw Error("Memory search query is too long");
        return respond(response, 200, {
          data: findRecords(dataDirectory(), query),
        });
      }
      if (url.pathname === "/api/v1/console/action" &&
          request.method === "POST") {
        if (!isLocalHost(request)) return respond(response, 403,
          { error: "Visual operator actions require localhost" });
        const body = await parseBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            typeof body.command !== "string" ||
            Object.keys(body).some(key =>
              !["command","input","workerId","acknowledgement"].includes(key))) {
          throw Error("Invalid bounded console action");
        }
        const dir = dataDirectory();
        let data;
        switch (body.command) {
          case "tick": data = tick(dir); break;
          case "pause":
          case "emergency": {
            const mode = body.command === "pause" ? "paused" : "emergency";
            data = engageInterlock(dir, mode, body.acknowledgement,
              "authenticated-local-console");
            break;
          }
          case "resume": data = resumeInterlock(dir, body.acknowledgement); break;
          case "benchmark":
            data = runLocalWorkerBenchmark(body.acknowledgement, 12);
            break;
          case "cycle":
            if (body.acknowledgement !== "RUN_APPROVED_CYCLE") {
              throw Error("Explicit RUN_APPROVED_CYCLE required");
            }
            data = await operationalCycle(dir);
            break;
          case "enqueue-numbers": {
            if (typeof body.input !== "string" || body.input.length > 1024) {
              throw Error("Bounded numeric input required");
            }
            const chunks = body.input.split(",");
            if (chunks.length < 2 || chunks.length > 64 ||
                chunks.some(x => !x.trim())) {
              throw Error("Expected 2–64 numerical samples");
            }
            const samples = chunks.map(Number);
            data = mesh.submitJob(dir, { type: "numeric_profile", samples });
            break;
          }
          case "enqueue-text":
            if (typeof body.input !== "string" ||
                Buffer.byteLength(body.input, "utf8") > 4096) {
              throw Error("Text input must be at most 4096 UTF-8 bytes");
            }
            data = mesh.submitJob(dir,
              { type: "text_analysis", text: body.input });
            break;
          case "local-once":
            if (typeof body.workerId !== "string" ||
                !/^[a-z][a-z0-9-]{1,47}$/.test(body.workerId)) {
              throw Error("Existing worker ID required");
            }
            data = localWorkOnce(dir, body.workerId);
            break;
          default: throw Error("Unsupported visual operator action");
        }
        return respond(response, 200, { data });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/ops/status") {
        return respond(response, 200, { data: interlockStatus() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/ops/doctor") {
        return respond(response, 200, { data: doctor() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/ops/metrics") {
        return respond(response, 200, { data: metricsStatus() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/ops/preflight") {
        return respond(response, 200, { data: hostingPreflight() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/ops/ready") {
        const ready = doctor();
        return respond(response, ready.readyForWork ? 200 : 503, {
          ready: ready.readyForWork, mode: ready.mode, criticalCount: ready.criticalCount,
        });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/ops/stop") {
        const body = await parseBody(request);
        if (!["paused", "emergency"].includes(body.mode)) {
          throw Error("Only pause/emergency is supported by the remote stop endpoint");
        }
        return respond(response, 200, {
          data: engageInterlock(dataDirectory(), body.mode,
            body.acknowledgement, "authenticated-remote-operator"),
        });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/status") {
        return respond(response, 200, { data: status() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/events") {
        const limit = Number(url.searchParams.get("limit") || 30);
        return respond(response, 200, { data: events(undefined, limit) });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/sources") {
        return respond(response, 200, { data: listSources(dataDirectory()) });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/memory") {
        const limit = Number(url.searchParams.get("limit") || 30);
        return respond(response, 200, { data: listRecords(dataDirectory(), limit) });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/lab/status") {
        return respond(response, 200, { data: laboratory.labStatus() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/intelligence/status") {
        return respond(response, 200, { data: intelligence.intelligenceStatus() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/mesh/status") {
        return respond(response, 200, { data: mesh.meshStatus() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/mesh/health") {
        return respond(response, 200, { data: inspectMeshHealth() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/mesh/workers") {
        return respond(response, 200, { data: mesh.listWorkers() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/mesh/jobs") {
        return respond(response, 200, { data: mesh.listJobs() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/mesh/audit") {
        return respond(response, 200, { data: mesh.auditEntries() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/lab/experiments") {
        return respond(response, 200, { data: laboratory.listExperiments() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/search") {
        const query = url.searchParams.get("q") || "";
        return respond(response, 200, { data: findRecords(dataDirectory(), query) });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/tick") {
        return respond(response, 200, { data: tick() });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/cycle") {
        return respond(response, 200, { data: await operationalCycle() });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/events") {
        const body = await parseBody(request);
        if (typeof body.kind !== "string") throw new Error("Event kind is required");
        return respond(response, 202, {
          data: recordSignal(body.kind, body.magnitude ?? 1, {
            key: typeof body.key === "string" ? body.key : null,
          }),
        });
      }
      return respond(response, 404, { error: "Endpoint not found" });
    } catch (error) {
      const stopped = /^ELDRITCH (paused|emergency):/.test(String(error.message));
      return respond(response, stopped ? 423 : 400, {
        error: String(error.message).slice(0, 160),
      });
    }
  });
  server.listen(port, bind, () => {
    console.log("ELDRITCH native API listening on " + bind + ":" + server.address().port);
  });
  const timer = setInterval(() => {
    try {
      if (interlockStatus().workAllowed) tick();
    } catch (error) { console.error("tick failed:", error.message); }
  }, 5_000);
  server.on("close", () => clearInterval(timer));
  return server;
}

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0] || "status";
  switch (command) {
    case "checkpoint": {
      const dir = dataDirectory();
      if (!argv[1] || argv[1] === "status") {
        return output(inspectOrganismCheckpoint(dir));
      }
      if (argv[1] === "verify") {
        return output(inspectOrganismCheckpoint(dir, { verifyFullReplay: true }));
      }
      if (argv[1] === "create") {
        return output(createOrganismCheckpoint(dir, argv[2]));
      }
      throw Error("Usage: checkpoint status|verify|create CREATE_TYPED_ORGANISM_CHECKPOINT");
    }
    case "journal-segments": {
      const dir = dataDirectory();
      if (!argv[1] || argv[1] === "status") {
        return output(physicalArchiveStatus(dir));
      }
      if (argv[1] === "build") {
        return output(materializePhysicalArchive(dir, argv[2]));
      }
      if (argv[1] === "verify") {
        return output(verifyPhysicalArchive(dir));
      }
      if (argv[1] === "range") {
        return output(readPhysicalArchivedRange(dir, Number(argv[2]),
          Number(argv[3] ?? 50)));
      }
      throw Error("Usage: journal-segments status|build BUILD_PHYSICAL_ARCHIVE_SEGMENTS|verify|range START [1-200]");
    }
    case "journal-index": {
      // An explicitly rebuildable read-only lookup aid, never a replacement
      // for authoritative journal replay and receipt/approval validation.
      const dir = dataDirectory();
      if (!argv[1] || argv[1] === "status") return output(journalIndexStatus(dir));
      if (argv[1] === "verify") return output(verifyJournalRangeIndex(dir));
      if (argv[1] === "build") return output(buildJournalRangeIndex(dir, argv[2]));
      if (argv[1] === "range") {
        return output(readIndexedHotRange(dir, Number(argv[2]), Number(argv[3] ?? 50)));
      }
      if (argv[1] === "archive-range") {
        return output(readIndexedArchivedRange(dir, Number(argv[2]), Number(argv[3] ?? 50)));
      }
      if (argv[1] === "logical-range") {
        return output(readIndexedLogicalRange(dir, Number(argv[2]), Number(argv[3] ?? 50)));
      }
      throw Error("Usage: journal-index status|verify|build BUILD_JOURNAL_RANGE_INDEX|range|archive-range|logical-range START [1-200]");
    }
    case "journal": {
      // Status/plan must never initialize or migrate a private organism.
      // A missing data directory is an explicit operator setup error.
      const dir = dataDirectory();
      if (!argv[1] || argv[1] === "status") {
        return output(inspectJournalCheckpoints(dir));
      }
      if (argv[1] === "plan") {
        return output(planJournalCompaction(dir, Number(argv[2] ?? 256)));
      }
      if (argv[1] === "archive") {
        return output(archiveJournal(dir, argv[2], Number(argv[3] ?? 256)));
      }
      throw Error("Usage: journal status|plan [1-256]|archive ARCHIVE_ELDRITCH_JOURNAL [1-256]");
    }
    case "delivery": {
      const dir = dataDirectory();
      birth(dir);
      if (argv[0] === "delivery" && argv[1] === "run") return output(deliverEvents(dir, Number(argv[2] ?? 16)));
      if (argv[1] === "archive") return output(archiveDeliveries(dir, argv[2]));
      if (argv[1] === "archives") return output(inspectDeliveryArchives(dir));
      if (!argv[1] || argv[1] === "status") return output(deliveryStatus(dir));
      throw Error("Usage: delivery status|run [LIMIT]|archive ARCHIVE_EVENT_DELIVERIES|archives");
    }
    case "subscriptions": {
      const dir = dataDirectory();
      birth(dir);
      if (argv[1] === "run") return output(dispatchBehaviorEvent(dir));
      if (argv[1] === "replay") {
        return output(replaySubscriptionDeadLetter(dir, Number(argv[2]), argv[3]));
      }
      if (!argv[1] || argv[1] === "status") return output(subscriptionStatus(dir));
      throw Error("Usage: subscriptions run|status|replay SEQUENCE REPLAY_BEHAVIOR_DEAD_LETTER");
    }
    case "canary": {
      if (argv[1] === "history") {
        if (!process.env.ELDRITCH_CANARY_EVIDENCE_DIR) {
          throw Error("Set ELDRITCH_CANARY_EVIDENCE_DIR for stored evidence");
        }
        return output(verifyCanaryEvidence(process.env.ELDRITCH_CANARY_EVIDENCE_DIR));
      }
      if (argv[1] !== "run") {
        throw Error("Usage: canary run|history (configure ELDRITCH_CANARY_* environment)");
      }
      // CLI only, never exposed via the authenticated HTTP API.
      // Running the probe does not initialize or write ELDRITCH data.
      const workerId = process.env.ELDRITCH_CANARY_WORKER_ID;
      const workerToken = process.env.ELDRITCH_CANARY_WORKER_TOKEN;
      const report = await probeCanary({
        url: process.env.ELDRITCH_CANARY_URL,
        expectedHost: process.env.ELDRITCH_CANARY_EXPECTED_HOST,
        expectedIdentity: process.env.ELDRITCH_CANARY_EXPECTED_IDENTITY,
        adminToken: process.env.ELDRITCH_CANARY_ADMIN_TOKEN,
        ...(workerId || workerToken ? { workerId, workerToken } : {}),
        // In the CLI, HTTP is never allowed even for local loopback.
        // Run the integration test for isolated loopback coverage.
        allowLoopback: false,
      });
      const evidenceDir = process.env.ELDRITCH_CANARY_EVIDENCE_DIR;
      const evidence = evidenceDir ?
        recordCanaryEvidence(evidenceDir, report) : null;
      output(evidence ? { report, evidence } : report);
      if (!report.passed) process.exitCode = 2;
      return;
    }
    case "ops": {
      const dir = dataDirectory();
      birth(dir);
      const action = argv[1] || "status";
      if (action === "status") return output(interlockStatus(dir));
      if (action === "doctor") return output(doctor(dir));
      if (action === "metrics") return output(metricsStatus(dir));
      if (action === "preflight") return output(hostingPreflight(dir));
      if (action === "audit") return output(interlockAudit(dir));
      if (action === "archive-audit") return output(archiveResilienceAudit(dir, argv[2]));
      if (action === "archives") return output(resilienceArchives(dir));
      if (action === "persistence") {
        const sub = argv[2] || "status";
        if (sub === "status") return output(persistenceStatus(dir));
        if (sub === "prepare") return output(preparePersistence(dir));
        if (sub === "verify") return output(verifyPersistence(dir));
        throw Error("Usage: ops persistence status|prepare|verify");
      }
      if (action === "release") {
        if (argv[2] !== "verify" || !argv[3]) {
          throw Error("Usage: ops release verify DEPLOYED_RELEASE_DIRECTORY");
        }
        return output(verifyRelease(argv[3]));
      }
      if (action === "restore-drill") {
        if (!argv[2]) throw Error("Usage: ops restore-drill SNAPSHOT_DIRECTORY");
        return output(restoreDrill(argv[2], { liveDirectory: dir }));
      }
      if (action === "pause") return output(
        engageInterlock(dir, "paused", argv[2]));
      if (action === "emergency") return output(
        engageInterlock(dir, "emergency", argv[2]));
      if (action === "resume") return output(
        resumeInterlock(dir, argv[2]));
      throw Error("Usage: ops status|doctor|metrics|preflight|audit|pause|emergency|resume|persistence|release|restore-drill");
    }
    case "init": return output(birth());
    case "status": return output(status());
    case "events": return output(events(undefined, Number(argv[1] || 30)));
    case "tick": return output(tick());
    case "cycle": return output(await operationalCycle());
    case "behavior": {
      const dir=dataDirectory(); birth(dir);
      if(argv[1]==="rules") return output(behavior.rules(dir));
      if(argv[1]==="tasks") return output(behavior.tasks(dir));
      if(argv[1]==="plan") return output(behavior.schedule(dir));
      if(argv[1]==="execute") {
        const approvedBudget = laboratory.activeConfig(dir).genome.attentionBudget;
        const requested = argv[2] === undefined ? approvedBudget : Number(argv[2]);
        if (!Number.isSafeInteger(requested) || requested < 0) throw Error("Invalid task budget");
        return output(behavior.execute(dir, Math.min(approvedBudget, requested)));
      }
      if(argv[1]==="approve") return output(behavior.approve(dir,argv[2]));
      if(argv[1]==="install") {
        if(!argv[2]) throw Error("Usage: behavior install PATH_TO_RULES_JSON");
        return output(behavior.installRules(dir,JSON.parse(readFileSync(argv[2],"utf8"))));
      }
      throw Error("Usage: behavior rules|tasks|plan|execute|approve|install");
    }
    case "lab": {
      const dir = dataDirectory();
      birth(dir);
      const action = argv[1] || "status";
      if (action === "status") return output(laboratory.labStatus(dir));
      if (action === "list") return output(laboratory.listExperiments(dir));
      if (action === "inspect") return output(laboratory.experimentDetail(dir, argv[2]));
      if (action === "verify") return output(laboratory.verifyExperiment(dir, argv[2]));
      if (action === "run") return output(laboratory.runExperiment(
        dir, Number(argv[2] ?? 13), Number(argv[3] ?? 8),
      ));
      if (action === "stage") return output(laboratory.stageExperiment(dir, argv[2]));
      if (action === "cancel") return output(laboratory.cancelExperiment(dir, argv[2]));
      if (action === "shadow") return output(laboratory.shadowExperiment(dir, argv[2]));
      if (action === "approve") return output(
        laboratory.approveExperiment(dir, argv[2], argv[3]));
      if (action === "promote") return output(
        laboratory.promoteExperiment(dir, argv[2], argv[3]));
      if (action === "rollback") return output(
        laboratory.rollbackConfig(dir, argv[2]));
      if (action === "audit") return output(laboratory.auditTrail(dir));
      throw Error("Usage: lab status|list|inspect|verify|run|stage|shadow|cancel|approve|promote|rollback|audit");
    }
    case "ai":
    case "intelligence": {
      const directory = dataDirectory();
      birth(directory);
      const action = argv[1] || "status";
      if (action === "status") return output(intelligence.intelligenceStatus(directory));
      if (action === "gap") return output(intelligence.capabilityGap());
      if (action === "audit") return output(intelligence.intelligenceAudit(directory));
      if (action === "configure") {
        if (!argv[2]) throw Error("Usage: ai configure OLLAMA_MODEL [LOCAL_PORT]");
        return output(intelligence.configureLocalModel(
          directory, argv[2], argv[3] === undefined ? 11434 : Number(argv[3])));
      }
      if (action === "benchmark") {
        if (argv[2] !== "I_APPROVE_BENCHMARK") {
          throw Error("Explicit local benchmark permission required: I_APPROVE_BENCHMARK");
        }
        return output(await intelligence.benchmarkLocal(directory));
      }
      if (action === "enable") return output(
        intelligence.enableLocalModel(directory, argv[2]));
      if (action === "disable") return output(
        intelligence.disableLocalModel(directory));
      if (action === "classify") {
        if (!argv[2]) throw Error("Usage: ai classify QUOTED_TEXT");
        return output(await intelligence.classifyIntelligence(argv[2], { directory }));
      }
      throw Error("Usage: ai status|gap|audit|configure|benchmark|enable|disable|classify");
    }
    case "mesh": {
      const directory = dataDirectory();
      const action = argv[1] || "status";
      // Health inspection must not initialize or mutate an absent organism.
      if (action === "benchmark") {
        return output(runLocalWorkerBenchmark(argv[2],
          argv[3]===undefined?12:Number(argv[3])));
      }
      if (action === "scheduler") {
        const operation=argv[2] || "status";
        if (operation==="status") return output(mesh.inspectScarcityScheduler(directory));
        if (operation==="preview") {
          if (!argv[3]) throw Error("Usage: mesh scheduler preview WORKER_ID");
          return output(mesh.previewScarcityForWorker(directory,argv[3]));
        }
        if (operation==="configure") {
          if (!["enable","disable"].includes(argv[3])) {
            throw Error("Usage: mesh scheduler configure enable|disable SCAN_LIMIT MAX_BYPASS_MS CONFIGURE_SCARCITY_AWARE_SCHEDULER");
          }
          return output(mesh.configureScarcityScheduler(directory,
            argv[3]==="enable",Number(argv[4]),Number(argv[5]),argv[6]));
        }
        throw Error("Usage: mesh scheduler status|preview WORKER_ID|configure");
      }
      if (action === "distribution") {
        const actionName = argv[2] || "status";
        if (actionName === "status") return output(mesh.inspectWorkerDistribution(directory));
        if (actionName === "configure") {
          if (!["enable","disable"].includes(argv[3])) {
            throw Error("Usage: mesh distribution configure enable|disable MAX_AHEAD GRACE_MS CONFIGURE_BOUNDED_WORKER_DISTRIBUTION");
          }
          return output(mesh.configureWorkerDistribution(directory,
            argv[3] === "enable", Number(argv[4]), Number(argv[5]), argv[6]));
        }
        throw Error("Usage: mesh distribution status|configure");
      }
      if (action === "capacity") {
        return output(mesh.inspectWorkerCapacity(directory));
      }
      if (action === "routing") {
        const operation = argv[2] || "status";
        if (operation === "status") return output(mesh.inspectWorkerRouting(directory));
        if (operation === "configure") {
          if (!argv[3] || !argv[4]) throw Error(
            "Usage: mesh routing configure WORKER_ID both|numeric|text MAX_SAMPLES MAX_TEXT_BYTES CONFIGURE_WORKER_ROUTING");
          return output(mesh.configureWorkerRouting(directory,
            argv[3], argv[4], Number(argv[5]), Number(argv[6]), argv[7]));
        }
        throw Error("Usage: mesh routing status|configure WORKER_ID both|numeric|text MAX_SAMPLES MAX_TEXT_BYTES CONFIGURE_WORKER_ROUTING");
      }
      if (action === "workflow") {
        const operation = argv[2] || "list";
        if (operation === "list") return output(mesh.listResultWorkflows(directory));
        if (operation === "diagnose") {
          if (!argv[3]) throw Error("Usage: mesh workflow diagnose ID");
          return output(mesh.diagnoseResultWorkflow(directory, argv[3]));
        }
        if (operation === "recoveries") {
          if (!argv[3]) throw Error("Usage: mesh workflow recoveries ID [LIMIT]");
          return output(mesh.workflowRecoveryHistory(directory, argv[3],
            Number(argv[4] ?? 16)));
        }
        if (operation === "recover-expired") {
          if (!argv[3]) throw Error("Usage: mesh workflow recover-expired ID RECOVER_EXPIRED_WORKFLOW_LEASES [1-4]");
          return output(mesh.recoverExpiredWorkflowLeases(directory,
            argv[3], argv[4], Number(argv[5] ?? 4)));
        }
        if (operation === "continuation") {
          if (!argv[3]) throw Error("Usage: mesh workflow continuation ID");
          return output(mesh.workflowContinuation(directory, argv[3]));
        }
        if (operation === "history") {
          if (!argv[3]) throw Error("Usage: mesh workflow history ID [LIMIT]");
          return output(mesh.workflowCheckpointHistory(directory, argv[3],
            Number(argv[4] ?? 12)));
        }
        if (operation === "checkpoint") {
          if (!argv[3]) throw Error("Usage: mesh workflow checkpoint ID CHECKPOINT_VERIFIED_WORKFLOW");
          return output(mesh.checkpointResultWorkflow(directory, argv[3], argv[4]));
        }
        if (operation === "policy") {
          if (!argv[3]) throw Error("Usage: mesh workflow policy ID MAX_JOBS MIN_INTERVAL_MS CONFIGURE_VERIFIED_WORKFLOW_POLICY");
          return output(mesh.configureResultWorkflowPolicy(directory,
            argv[3], Number(argv[4]), Number(argv[5]), argv[6]));
        }
        if (operation === "inspect") {
          if (!argv[3]) throw Error("Usage: mesh workflow inspect ID");
          return output(mesh.inspectResultWorkflow(directory, argv[3]));
        }
        if (operation === "step") {
          if (!argv[3]) throw Error("Usage: mesh workflow step ID STEP_VERIFIED_RESULT_WORKFLOW [1-4]");
          return output(mesh.stepResultWorkflow(directory, argv[3], argv[4],
            Number(argv[5] ?? 4)));
        }
        if (operation === "preview" || operation === "stage") {
          if (!argv[3]) throw Error("Usage: mesh workflow preview|stage JSON_PATH [STAGE_VERIFIED_RESULT_WORKFLOW]");
          const size = statSync(argv[3]);
          if (!size.isFile() || size.size > 128 * 1024) {
            throw Error("Workflow input must be a regular JSON file under 128 KiB");
          }
          const spec = JSON.parse(readFileSync(argv[3], "utf8"));
          if (operation === "preview") return output(mesh.previewResultWorkflow(spec));
          return output(mesh.stageResultWorkflow(directory, spec, argv[4]));
        }
        throw Error("Usage: mesh workflow diagnose ID|recoveries ID [LIMIT]|recover-expired ID RECOVER_EXPIRED_WORKFLOW_LEASES [1-4]|list|inspect ID|continuation ID|history ID [LIMIT]|checkpoint ID CHECKPOINT_VERIFIED_WORKFLOW|policy ID MAX_JOBS MIN_INTERVAL_MS CONFIGURE_VERIFIED_WORKFLOW_POLICY|preview PATH|stage PATH STAGE_VERIFIED_RESULT_WORKFLOW|step ID STEP_VERIFIED_RESULT_WORKFLOW [1-4]");
      }
      if (action === "plan") {
        const operation = argv[2] || "list";
        if (operation === "list") return output(mesh.listTaskPlans(directory));
        if (operation === "inspect") return output(mesh.inspectTaskPlan(directory, argv[3]));
        if (operation === "dispatch") {
          if (!argv[3]) throw Error("Usage: mesh plan dispatch PLAN_ID DISPATCH_APPROVED_MESH_PLAN [1-8]");
          return output(mesh.dispatchTaskPlan(directory, argv[3], argv[4],
            Number(argv[5] ?? 4)));
        }
        if (["dry-run", "stage"].includes(operation)) {
          if (!argv[3]) throw Error("Usage: mesh plan dry-run|stage PATH [STAGE_APPROVED_MESH_PLAN]");
          const size = statSync(argv[3]);
          if (!size.isFile() || size.size > 128 * 1024) {
            throw Error("Plan input must be a regular JSON file under 128 KiB");
          }
          const spec = JSON.parse(readFileSync(argv[3], "utf8"));
          if (operation === "dry-run") return output(mesh.dryRunTaskPlan(spec));
          return output(mesh.stageTaskPlan(directory, spec, argv[4]));
        }
        throw Error("Usage: mesh plan list|inspect ID|dry-run PATH|stage PATH STAGE_APPROVED_MESH_PLAN|dispatch ID DISPATCH_APPROVED_MESH_PLAN [1-8]");
      }
      if (action === "health") return output(inspectMeshHealth(directory));
      if (action === "health-history") return output(readMeshHealthHistory(directory));
      if (action === "health-record") return output(recordMeshHealth(directory, argv[2]));
      if (action === "recovery") {
        const operation = argv[2] || "status";
        if (operation === "status") return output(mesh.recoveryScheduleStatus(directory));
        if (operation === "plan") return output(mesh.planScheduledRecovery(directory));
        if (operation === "receipts") return output(mesh.inspectRecoveryReceipts(
          directory, Number(argv[3] ?? 20)));
        if (operation === "configure") {
          if (!["enable", "disable"].includes(argv[3])) {
            throw Error("Usage: mesh recovery configure enable|disable INTERVAL_MS MAX_PER_RUN CONFIGURE_MESH_RECOVERY_SCHEDULE");
          }
          return output(mesh.configureRecoverySchedule(directory,
            argv[3] === "enable", Number(argv[4]), Number(argv[5]), argv[6]));
        }
        if (operation === "tick") {
          return output(mesh.runScheduledRecovery(directory, argv[3]));
        }
        throw Error("Usage: mesh recovery status|plan|receipts [1-64]|configure|tick");
      }
      birth(directory);
      if (action === "status") return output(mesh.meshStatus(directory));
      if (action === "workers") return output(mesh.listWorkers(directory));
      if (action === "jobs") return output(mesh.listJobs(directory, Number(argv[2] ?? 30)));
      if (action === "audit") return output(mesh.auditEntries(directory));
      if (action === "archive-audit") return output(mesh.archiveMeshAudit(directory, argv[2]));
      if (action === "archives") return output(mesh.inspectMeshArchives(directory,
        argv[2] === undefined ? null : Number(argv[2])));
      if (action === "archive-jobs") return output(mesh.archiveTerminalJobs(directory, argv[2]));
      if (action === "job-archives") return output(mesh.inspectTerminalJobArchives(directory));
      if (action === "sweep") return output(mesh.sweepExpired(directory));
      if (action === "provision") return output(mesh.provisionWorker(directory, argv[2]));
      if (action === "disable") return output(mesh.disableWorker(directory, argv[2]));
      if (action === "cancel") return output(mesh.cancelJob(directory, argv[2]));
      if (action === "local-once") return output(localWorkOnce(directory, argv[2] || "host-local"));
      if (action === "enqueue-text") {
        if (!argv[3]) throw Error("Usage: mesh enqueue-text KEY TEXT");
        return output(mesh.submitJob(directory,
          { type: "text_analysis", text: argv[3] },
          argv[2] === "auto" ? null : argv[2]));
      }
      if (action === "enqueue-numbers") {
        if (!argv[3]) throw Error("Usage: mesh enqueue-numbers KEY COMMA_SEPARATED_VALUES");
        const samples = argv[3].split(",").map(v => Number(v));
        return output(mesh.submitJob(directory,
          { type: "numeric_profile", samples },
          argv[2] === "auto" ? null : argv[2]));
      }
      if (action === "seed-memory") {
        const count = Number(argv[2] ?? 5);
        if (!Number.isSafeInteger(count) || count < 1 || count > 20) {
          throw Error("seed-memory count must be 1–20");
        }
        const records = listRecords(directory, 10_000).slice(-count);
        const results = records.map(record => mesh.submitJob(directory, {
          type: "text_analysis",
          text: record.item.title + "\n" + record.item.summary,
          sourceHash: record.hash,
        }, "observation:" + record.hash));
        return output({ considered: records.length,
          added: results.filter(result => !result.duplicate).length,
          duplicates: results.filter(result => result.duplicate).length });
      }
      throw Error("Usage: mesh scheduler|benchmark|distribution|capacity|routing|workflow|plan|health|health-history|health-record RECORD_MESH_HEALTH|recovery status|plan|configure|tick|status|workers|jobs|audit|sweep|provision|disable|cancel|local-once|enqueue-text|enqueue-numbers|seed-memory");
    }
    case "run": {
      const interval = Number(process.env.ELDRITCH_NATIVE_POLL_MS || 5000);
      if (!Number.isSafeInteger(interval) || interval < 1000 || interval > 60000) {
        throw new Error("Poll interval must be between 1 and 60 seconds");
      }
      birth();
      await operationalCycle();
      let busy = false;
      setInterval(async () => {
        if (busy) return;
        busy = true;
        try { await operationalCycle(); } catch (error) { console.error(error.message); }
        finally { busy = false; }
      }, interval);
      return output({ running: true, pollMs: interval });
    }
    case "record": {
      const kind = argv[1];
      const magnitude = Number(argv[2] || 1);
      return output(recordSignal(kind, magnitude));
    }
    case "experiment": return output(evolve(Number(argv[1] || 13)));
    case "sources": {
      const action = argv[1] || "list";
      const dir = dataDirectory();
      birth(dir);
      if (action === "list") return output(listSources(dir));
      if (action === "add") {
        if (!argv[2] || !argv[3]) throw new Error("Usage: sources add NAME HTTPS_URL [jsonfeed|github-releases] [INTERVAL_MIN]");
        return output(registerSource(
          dir, argv[2], argv[3], argv[4] || "jsonfeed",
          Number(argv[5] || 15) * 60_000,
        ));
      }
      if (action === "enable" || action === "disable") {
        if (!argv[2]) throw new Error("Source ID is required");
        return output(setSourceEnabled(dir, argv[2], action === "enable"));
      }
      throw new Error("Unknown sources action");
    }
    case "memory": {
      const dir = dataDirectory();
      birth(dir);
      const action = argv[1] || "stats";
      if (action === "index") return output(rebuildMemoryIndex(dir));
      if (action === "index-status") return output(memoryIndexStatus(dir));
      if (action === "retrieve") return output(retrieveMemory(dir, argv[2]));
      if (action === "stats") return output(memoryStats(dir));
      if (action === "list") return output(listRecords(dir, Number(argv[2] || 20)));
      if (action === "find") {
        if (!argv[2]) throw new Error("Search phrase is required");
        return output(findRecords(dir, argv[2], 30));
      }
      throw new Error("Unknown memory action");
    }
    case "sync": {
      const dir = dataDirectory();
      birth(dir);
      if (!argv[2]) throw new Error("Usage: sync export|import PATH (ELDRITCH_SYNC_KEY required)");
      if (argv[1] === "export") return output(exportFile(dir, argv[2], argv[3] || ""));
      if (argv[1] === "import") return output(importFile(dir, argv[2]));
      throw new Error("Unknown sync action");
    }
    case "backup": {
      if (argv[1] === "verify") {
        if (!argv[2]) throw new Error("Usage: backup verify SNAPSHOT_DIRECTORY");
        return output(verifySnapshot(argv[2]));
      }
      if (!argv[1]) throw new Error("Backup destination is required");
      return output(backup(argv[1]));
    }
    case "serve": return serve();
    default: throw new Error("Unknown command: " + command);
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  main().catch((error) => {
    console.error("ELDRITCH error:", error.message);
    process.exitCode = 2;
  });
}
