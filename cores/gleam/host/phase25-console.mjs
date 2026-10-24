// Phase 25 — consolidated read-only control-plane projection.
// No synthetic counters: unavailable modules are explicitly marked as unavailable.
// Security boundary: ONLY the caller (cli.mjs) authorizes bearer credentials.
import { dataDirectory } from "./store.mjs";
import { status, events } from "./runtime.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import { doctor } from "./resilience-doctor.mjs";
import { metricsStatus } from "./operational-metrics.mjs";
import { listSources } from "./perception.mjs";
import { memoryStats, listRecords } from "./memory.mjs";
import * as mesh from "./mesh-state.mjs";
import { inspectMeshHealth } from "./mesh-health.mjs";
import * as laboratory from "./evolution-control.mjs";
import * as intelligence from "./intelligence-control.mjs";
import { deliveryStatus } from "./event-delivery.mjs";
import { subscriptionStatus } from "./event-subscriptions.mjs";
import { inspectOrganismCheckpoint } from "./organism-checkpoint.mjs";
import { inspectJournalCheckpoints } from "./journal-checkpoints.mjs";

const available = (reader) => {
  try { return { available: true, data: reader() }; }
  catch (error) {
    return { available: false, error: String(error?.message || error).slice(0, 160) };
  }
};

// Keep every existing subsystem, but make refreshes cheap. The original
// unscoped endpoint still returns ALL modules for backward compatibility.
export const CONSOLE_OVERVIEW_MODULES = Object.freeze([
  "identity", "interlock", "doctor", "mesh", "workers", "jobs",
  "health", "routing", "capacity", "distribution", "scheduler",
  "workflows", "recovery", "archives", "memory", "events",
]);

function moduleReaders(directory, now) {
  return {
    identity: () => status(directory),
    interlock: () => interlockStatus(directory),
    doctor: () => doctor(directory),
    metrics: () => metricsStatus(directory),
    mesh: () => mesh.meshStatus(directory),
    workers: () => mesh.listWorkers(directory).slice(0, 64),
    jobs: () => mesh.listJobs(directory, 60),
    health: () => inspectMeshHealth(directory),
    routing: () => mesh.inspectWorkerRouting(directory, now),
    capacity: () => mesh.inspectWorkerCapacity(directory, now),
    distribution: () => mesh.inspectWorkerDistribution(directory, now),
    scheduler: () => mesh.inspectScarcityScheduler(directory, now),
    plans: () => mesh.listTaskPlans(directory, now),
    workflows: () => mesh.listResultWorkflows(directory, now),
    recovery: () => mesh.recoveryScheduleStatus(directory),
    archives: () => mesh.inspectMeshArchives(directory),
    memory: () => memoryStats(directory),
    memories: () => listRecords(directory, 16),
    events: () => events(directory, 40),
    meshAudit: () => mesh.auditEntries(directory, 30),
    sources: () => listSources(directory),
    laboratory: () => laboratory.labStatus(directory),
    experiments: () => laboratory.listExperiments(directory),
    intelligence: () => intelligence.intelligenceStatus(directory),
    delivery: () => deliveryStatus(directory),
    subscriptions: () => subscriptionStatus(directory),
    checkpoint: () => inspectOrganismCheckpoint(directory),
    journal: () => inspectJournalCheckpoints(directory),
  };
}

export function commandCenterModule(directory = dataDirectory(), name) {
  const readers = moduleReaders(directory, Date.now());
  if (typeof name !== "string" || !Object.hasOwn(readers, name)) {
    throw Error("Unknown dashboard module");
  }
  return { name, ...available(readers[name]) };
}

export function commandCenterSnapshot(directory = dataDirectory(), scope = "full") {
  if (scope !== "full" && scope !== "overview") {
    throw Error("Unsupported command-center snapshot scope");
  }
  const now = Date.now();
  const readers = moduleReaders(directory, now);
  const names = scope === "overview" ?
    CONSOLE_OVERVIEW_MODULES : Object.keys(readers);
  const sections = {};
  for (const name of names) sections[name] = available(readers[name]);
  return {
    schema: 1,
    product: "ELDRITCH",
    phase: 25,
    coordinator: "single-host",
    readOnly: true,
    at: now,
    scope,
    visualModel: "decorative-simulation-over-real-telemetry",
    sections,
  };
}
