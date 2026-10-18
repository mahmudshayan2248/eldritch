// Hypothetical worker placement with zones, preferences and explicit trust gates.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone,
} from "./primitives.mjs";
import { normalizeTopology, shortestRoute } from "./network-topology.mjs";
import { normalizeCapacity } from "./resource-ledger.mjs";

export function normalizePlacementJob(raw) {
  object(raw);
  const id = identifier(raw.id);
  const requiredRoles = boundedArray(raw.requiredRoles ?? [],
    16).map(identifier);
  const allowedZones = boundedArray(raw.allowedZones ?? [],
    32).map(identifier);
  const forbiddenHosts = boundedArray(raw.forbiddenHosts ?? [],
    32).map(identifier);
  const demand = normalizeCapacity(raw.demand ?? {});
  const priority = integer(raw.priority ?? 0, -100, 100);
  const trustRequired = raw.trustRequired ?? "private";
  assert(["private", "public", "isolated"].includes(trustRequired),
    "E_PLACEMENT_TRUST", "Invalid trust requirement");
  const adjacentTo = raw.adjacentTo === undefined ? null :
    identifier(raw.adjacentTo);
  return { id, requiredRoles, allowedZones,
    forbiddenHosts, demand, priority, trustRequired, adjacentTo };
}
export function normalizePlacementHost(raw) {
  object(raw);
  const id = identifier(raw.id);
  const roles = boundedArray(raw.roles ?? [], 32).map(identifier);
  const zone = identifier(raw.zone ?? "local");
  const trust = raw.trust ?? "isolated";
  assert(["private", "public", "isolated"].includes(trust),
    "E_PLACEMENT_TRUST", "Invalid host trust");
  const resources = normalizeCapacity(raw.resources ?? {});
  const enabled = raw.enabled !== false;
  return { id, zone, trust, roles, resources, enabled };
}
export function normalizePlacement(raw) {
  object(raw);
  const hosts = boundedArray(raw.hosts ?? [], 64)
    .map(normalizePlacementHost);
  const jobs = boundedArray(raw.jobs ?? [], 64)
    .map(normalizePlacementJob);
  const hostIds = new Set();
  for (const host of hosts) {
    assert(!hostIds.has(host.id), "E_PLACEMENT_DUP",
      "Duplicate host id");
    hostIds.add(host.id);
  }
  const jobIds = new Set();
  for (const job of jobs) {
    assert(!jobIds.has(job.id), "E_PLACEMENT_DUP",
      "Duplicate job id");
    jobIds.add(job.id);
  }
  return { hosts, jobs };
}
export function placementEligible(host, job) {
  const node = normalizePlacementHost(host);
  const task = normalizePlacementJob(job);
  const reasons = [];
  if (!node.enabled) reasons.push("disabled");
  if (task.allowedZones.length &&
    !task.allowedZones.includes(node.zone)) reasons.push("zone");
  if (task.forbiddenHosts.includes(node.id)) reasons.push("forbidden");
  if (!task.requiredRoles.every(role => node.roles.includes(role))) {
    reasons.push("role");
  }
  if (task.trustRequired !== "public" && node.trust !== "private") {
    reasons.push("trust");
  }
  for (const [resource, amount] of Object.entries(task.demand)) {
    if ((node.resources[resource] ?? 0) < amount) {
      reasons.push("resource:" + resource);
    }
  }
  return { eligible: reasons.length === 0, reasons };
}
export function placementCandidates(raw, jobId) {
  const state = normalizePlacement(raw);
  const key = identifier(jobId);
  const job = state.jobs.find(item => item.id === key);
  assert(job !== undefined, "E_PLACEMENT_JOB",
    "Unknown placement job");
  return state.hosts.map(host => ({
    host: host.id,
    ...placementEligible(host, job),
    headroom: Object.entries(job.demand).reduce((sum, [name, amount]) =>
      sum + (host.resources[name] ?? 0) - amount, 0),
  })).sort((a, b) => Number(b.eligible) - Number(a.eligible) ||
    b.headroom - a.headroom || a.host.localeCompare(b.host));
}
export function planPlacement(raw) {
  const state = normalizePlacement(raw);
  const working = new Map(state.hosts.map(host => [
    host.id, safeClone(host.resources),
  ]));
  const assigned = [];
  const rejected = [];
  const jobs = [...state.jobs].sort((a, b) =>
    b.priority - a.priority || a.id.localeCompare(b.id));
  for (const job of jobs) {
    const eligible = state.hosts.filter(host =>
      placementEligible({ ...host, resources: working.get(host.id) },
        job).eligible).sort((a, b) => {
      const freeA = Object.values(working.get(a.id)).reduce((x, y) => x + y, 0);
      const freeB = Object.values(working.get(b.id)).reduce((x, y) => x + y, 0);
      return freeB - freeA || a.id.localeCompare(b.id);
    });
    if (!eligible.length) {
      rejected.push({ job: job.id, reason: "no-admissible-host" });
      continue;
    }
    const selected = eligible[0];
    assigned.push({ job: job.id, host: selected.id });
    for (const [resource, amount] of Object.entries(job.demand)) {
      working.get(selected.id)[resource] -= amount;
    }
  }
  return {
    readOnly: true,
    applied: false,
    assigned, rejected,
    remaining: Object.fromEntries(working),
    fingerprint: digest(state),
  };
}
export function antiAffinityViolations(plan, pairs) {
  object(plan);
  const exclusions = boundedArray(pairs, 128);
  const byJob = new Map(plan.assigned.map(item =>
    [item.job, item.host]));
  const violations = [];
  for (const pair of exclusions) {
    const jobs = boundedArray(pair, 2).map(identifier);
    assert(jobs.length === 2, "E_ANTIAFFINITY", "Expected a pair");
    if (byJob.has(jobs[0]) && byJob.get(jobs[0]) === byJob.get(jobs[1])) {
      violations.push({ jobs, host: byJob.get(jobs[0]) });
    }
  }
  return violations;
}
export function rebalancePreview(raw, current) {
  const state = normalizePlacement(raw);
  const baseline = boundedArray(current, 64).map(item => ({
    job: identifier(item.job), host: identifier(item.host),
  }));
  const proposed = planPlacement(state);
  const old = new Map(baseline.map(item => [item.job, item.host]));
  const migrations = proposed.assigned.filter(item =>
    old.has(item.job) && old.get(item.job) !== item.host)
    .map(item => ({ job: item.job, from: old.get(item.job),
      to: item.host }));
  return {
    previewOnly: true, migrations,
    proposed, noActualMigrationPerformed: true,
  };
}
export function failoverPlacement(raw, failedHosts) {
  const state = normalizePlacement(raw);
  const failures = new Set(boundedArray(failedHosts, 64).map(identifier));
  const changed = {
    ...state,
    hosts: state.hosts.map(host => ({
      ...host, enabled: host.enabled && !failures.has(host.id),
    })),
  };
  return {
    failed: [...failures].sort(),
    placement: planPlacement(changed),
    simulated: true,
  };
}
export function zoneSpread(plan, raw) {
  const state = normalizePlacement(raw);
  const hosts = new Map(state.hosts.map(node => [node.id, node]));
  const spread = new Map();
  for (const entry of plan.assigned) {
    const zone = hosts.get(entry.host)?.zone ?? "unknown";
    spread.set(zone, (spread.get(zone) ?? 0) + 1);
  }
  return [...spread].sort(([a], [b]) => a.localeCompare(b))
    .map(([zone, count]) => ({ zone, count }));
}
export function deploymentRiskPreview(raw) {
  const state = normalizePlacement(raw);
  const plan = planPlacement(state);
  const spread = zoneSpread(plan, state);
  return {
    jobs: state.jobs.length,
    assigned: plan.assigned.length,
    rejected: plan.rejected.length,
    concentration: spread.length ?
      Math.max(...spread.map(entry => entry.count)) /
        Math.max(1, plan.assigned.length) : null,
    spread, independentCoordinators: false,
    readyToDeploy: false,
    reviewRequired: true,
  };
}
