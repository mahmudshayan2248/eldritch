// Phase 21: bounded, owner-approved worker capability inventory and pure routing.
// This is a single-host routing policy, NOT trusted hardware auto-discovery.
// No shell, network, model execution, credentials or side effects.
import { createHash } from "node:crypto";
import { validateWork } from "./mesh-work.mjs";

export const WORKER_ROUTING_ACK = "CONFIGURE_WORKER_ROUTING";
export const ROUTING_TYPES = Object.freeze(["numeric_profile", "text_analysis"]);
const MODES = Object.freeze({
  both: ["numeric_profile", "text_analysis"],
  numeric: ["numeric_profile"],
  text: ["text_analysis"],
});
const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validInt = (n, lo, hi) =>
  Number.isSafeInteger(n) && n >= lo && n <= hi;

export function configuredWorkerRouting(mode, maxSamples, maxTextBytes,
  updatedAt, revision) {
  if (!Object.hasOwn(MODES, mode) ||
      !validInt(maxSamples, 2, 64) ||
      !validInt(maxTextBytes, 1, 4096) ||
      !validInt(updatedAt, 0, Number.MAX_SAFE_INTEGER) ||
      !validInt(revision, 1, Number.MAX_SAFE_INTEGER)) {
    throw Error("Worker routing requires both|numeric|text, 2–64 samples, 1–4096 UTF-8 bytes");
  }
  return {
    schema: 1, types: [...MODES[mode]], maxSamples, maxTextBytes,
    updatedAt, revision,
  };
}

export function workerRouting(worker) {
  if (worker.routing === undefined) {
    // All older workers already implement both bounded operations. Keep
    // their original claim behavior until an owner explicitly restricts it.
    return { schema: 1, types: [...ROUTING_TYPES],
      maxSamples: 64, maxTextBytes: 4096,
      source: "legacy-default", revision: 0 };
  }
  const p = worker.routing;
  if (!p || typeof p !== "object" || Array.isArray(p) ||
      Object.keys(p).sort().join(",") !==
        "maxSamples,maxTextBytes,revision,schema,types,updatedAt" ||
      p.schema !== 1 ||
      !validInt(p.maxSamples, 2, 64) ||
      !validInt(p.maxTextBytes, 1, 4096) ||
      !validInt(p.updatedAt, 0, Number.MAX_SAFE_INTEGER) ||
      !validInt(p.revision, 1, Number.MAX_SAFE_INTEGER) ||
      !Array.isArray(p.types) ||
      p.types.length < 1 || p.types.length > 2 ||
      [...p.types].sort().join(",") !==
        [...new Set(p.types)].sort().join(",") ||
      p.types.some(type => !ROUTING_TYPES.includes(type)) ||
      p.types.join(",") !== ROUTING_TYPES.filter(type =>
        p.types.includes(type)).join(",")) {
    throw Error("Invalid persisted Phase 21 worker routing profile");
  }
  return { ...p, types: [...p.types], source: "owner-configured" };
}

export function routingProfileDigest(profile) {
  const { source: ignored, ...persisted } = profile;
  return sha(persisted);
}

export function validateRoutingLedger(state) {
  const events = [...(state.auditArchives ?? []).flatMap(page => page.entries),
    ...(state.audit ?? [])].filter(event =>
    event.action === "phase21-worker-routing");
  const latest = new Map();
  for (const event of events) {
    if (!event.details || typeof event.details.workerId !== "string" ||
        !validInt(event.details.revision, 1, Number.MAX_SAFE_INTEGER) ||
        !/^[a-f0-9]{64}$/.test(event.details.profileDigest ?? "")) {
      throw Error("Phase 21 worker routing audit malformed");
    }
    const previous = latest.get(event.details.workerId);
    if (previous && previous.revision >= event.details.revision) {
      throw Error("Phase 21 worker routing revisions out of order");
    }
    latest.set(event.details.workerId,
      { ...event.details, at: event.at });
  }
  const workers = new Map(state.workers.map(w => [w.id, w]));
  for (const worker of state.workers) {
    const profile = workerRouting(worker);
    const evidence = latest.get(worker.id);
    if (worker.routing === undefined ? Boolean(evidence) :
        !evidence || evidence.revision !== profile.revision ||
        evidence.at !== profile.updatedAt ||
        evidence.profileDigest !== routingProfileDigest(profile)) {
      throw Error("Phase 21 worker routing audit anchor mismatch");
    }
  }
  for (const id of latest.keys()) {
    if (!workers.has(id)) throw Error("Phase 21 routing audit references missing worker");
  }
  return true;
}

export function canWorkerPerform(worker, rawSpec) {
  if (!worker.enabled) return false;
  const p = workerRouting(worker);
  const spec = validateWork(rawSpec);
  if (!p.types.includes(spec.type)) return false;
  if (spec.type === "numeric_profile") return spec.samples.length <= p.maxSamples;
  return Buffer.byteLength(spec.text, "utf8") <= p.maxTextBytes;
}

export function selectPendingForWorker(state, worker, now) {
  if (!validInt(now, 0, Number.MAX_SAFE_INTEGER)) {
    throw Error("Invalid worker routing clock");
  }
  return state.jobs.filter(job =>
    job.state === "pending" && job.readyAt <= now &&
    canWorkerPerform(worker, job.spec))
    .sort((a, b) =>
      a.readyAt - b.readyAt || a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id))[0] ?? null;
}

export function routingDiagnostics(state, now, offlineMs = 90_000) {
  if (!validInt(now, 0, Number.MAX_SAFE_INTEGER) ||
      !validInt(offlineMs, 1000, 3_600_000)) {
    throw Error("Invalid routing diagnostics clock");
  }
  validateRoutingLedger(state);
  const active = new Set(state.jobs.filter(j => j.state === "leased")
    .map(j => j.lease.workerId));
  const workers = state.workers.map(w => {
    const profile = workerRouting(w);
    const online = w.enabled && w.lastSeenMs > 0 &&
      w.lastSeenMs <= now && now - w.lastSeenMs <= offlineMs;
    return {
      id: w.id, enabled: w.enabled, online,
      occupied: active.has(w.id),
      availableForClaim: online && !active.has(w.id),
      types: profile.types, maxSamples: profile.maxSamples,
      maxTextBytes: profile.maxTextBytes,
      routingSource: profile.source, revision: profile.revision,
    };
  });
  const ready = state.jobs.filter(j =>
    j.state === "pending" && j.readyAt <= now);
  const byId = new Map(state.workers.map(w => [w.id, w]));
  const rows = ready.map(job => {
    const supported = workers.filter(w =>
      canWorkerPerform(byId.get(w.id), job.spec));
    const readyWorkers = supported.filter(w => w.availableForClaim);
    return {
      id: job.id, type: job.spec.type,
      eligibleEnabledWorkers: supported.length,
      onlineAvailableWorkers: readyWorkers.length,
      status: !supported.length ? "no-compatible-enabled-worker" :
        !readyWorkers.length ? "compatible-worker-unavailable" : "routable",
    };
  });
  const counts = {
    ready: ready.length, routable: rows.filter(r =>
      r.status === "routable").length,
    incompatible: rows.filter(r =>
      r.status === "no-compatible-enabled-worker").length,
    temporarilyUnavailable: rows.filter(r =>
      r.status === "compatible-worker-unavailable").length,
    delayed: state.jobs.filter(j =>
      j.state === "pending" && j.readyAt > now).length,
  };
  return {
    schema: 1, at: now, coordinator: "single-host-file-ledger",
    readOnly: true, hardwareAutodiscovery: false, routeMutation: false,
    capabilitiesSource: "operator-approved-or-legacy-worker-implementation",
    counts, workers, readyJobs: rows.slice(0, 24),
    truncatedReadyJobs: Math.max(0, rows.length - 24),
  };
}
