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

export function commandCenterSnapshot(directory = dataDirectory()) {
  const now = Date.now();
  const sections = {
    identity: available(() => status(directory)),
    interlock: available(() => interlockStatus(directory)),
    doctor: available(() => doctor(directory)),
    metrics: available(() => metricsStatus(directory)),
    mesh: available(() => mesh.meshStatus(directory)),
    workers: available(() => mesh.listWorkers(directory).slice(0, 64)),
    jobs: available(() => mesh.listJobs(directory, 60)),
    health: available(() => inspectMeshHealth(directory)),
    routing: available(() => mesh.inspectWorkerRouting(directory, now)),
    capacity: available(() => mesh.inspectWorkerCapacity(directory, now)),
    distribution: available(() => mesh.inspectWorkerDistribution(directory, now)),
    scheduler: available(() => mesh.inspectScarcityScheduler(directory, now)),
    plans: available(() => mesh.listTaskPlans(directory, now)),
    workflows: available(() => mesh.listResultWorkflows(directory, now)),
    recovery: available(() => mesh.recoveryScheduleStatus(directory)),
    archives: available(() => mesh.inspectMeshArchives(directory)),
    memory: available(() => memoryStats(directory)),
    memories: available(() => listRecords(directory, 16)),
    events: available(() => events(directory, 40)),
    meshAudit: available(() => mesh.auditEntries(directory, 30)),
    sources: available(() => listSources(directory)),
    laboratory: available(() => laboratory.labStatus(directory)),
    experiments: available(() => laboratory.listExperiments(directory).slice(0, 20)),
    intelligence: available(() => intelligence.intelligenceStatus(directory)),
    delivery: available(() => deliveryStatus(directory)),
    subscriptions: available(() => subscriptionStatus(directory)),
    checkpoint: available(() => inspectOrganismCheckpoint(directory)),
    journal: available(() => inspectJournalCheckpoints(directory)),
  };
  return {
    schema: 1,
    product: "ELDRITCH",
    phase: 25,
    coordinator: "single-host",
    readOnly: true,
    at: now,
    visualModel: "decorative-simulation-over-real-telemetry",
    sections,
  };
}
