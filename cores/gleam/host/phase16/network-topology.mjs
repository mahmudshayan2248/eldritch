// Offline deployment network-graph planning; never probes a real host or port.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";
export function normalizeHost(raw) {
  object(raw, "topology host");
  const id = identifier(raw.id);
  const roles = boundedArray(raw.roles ?? [], 32).map(identifier);
  const zone = identifier(raw.zone ?? "local");
  const capacity = integer(raw.capacity ?? 1, 0, 1_000_000);
  const available = raw.available !== false;
  const trust = ["private", "public", "isolated"].includes(raw.trust) ?
    raw.trust : "isolated";
  return { id, zone, roles, capacity, available, trust,
    metadata: safeClone(object(raw.metadata ?? {})) };
}
export function normalizeLink(raw) {
  object(raw, "topology link");
  const id = identifier(raw.id);
  const from = identifier(raw.from);
  const to = identifier(raw.to);
  const latencyMs = integer(raw.latencyMs ?? 1, 0, 3_600_000);
  const bandwidth = integer(raw.bandwidth ?? 1, 0, 1_000_000_000);
  const available = raw.available !== false;
  const encrypted = raw.encrypted === true;
  const direction = raw.direction ?? "both";
  assert(["both", "forward"].includes(direction), "E_TOPOLOGY_DIR",
    "Unknown link direction");
  return {
    id, from, to, latencyMs, bandwidth,
    available, encrypted, direction,
  };
}
export function normalizeTopology(raw) {
  object(raw);
  const hosts = boundedArray(raw.hosts ?? [], 256)
    .map(normalizeHost);
  const links = boundedArray(raw.links ?? [], 2048)
    .map(normalizeLink);
  const nodes = new Set();
  const edges = new Set();
  for (const host of hosts) {
    assert(!nodes.has(host.id), "E_TOPOLOGY_DUP", "Duplicate host");
    nodes.add(host.id);
  }
  for (const link of links) {
    assert(!edges.has(link.id), "E_TOPOLOGY_DUP", "Duplicate link");
    assert(nodes.has(link.from) && nodes.has(link.to),
      "E_TOPOLOGY_HOST", "Link endpoint missing");
    edges.add(link.id);
  }
  return { hosts: hosts.sort((a, b) =>
    a.id.localeCompare(b.id)), links: links.sort((a, b) =>
    a.id.localeCompare(b.id)) };
}
export function topologyAdjacency(raw, options = {}) {
  const graph = normalizeTopology(raw);
  object(options);
  const minimumBandwidth = integer(options.minimumBandwidth ?? 0,
    0, 1_000_000_000);
  const encryptionRequired = options.encryptionRequired === true;
  const availableOnly = options.availableOnly !== false;
  const hosts = new Map(graph.hosts.map(host => [host.id, host]));
  const map = new Map(graph.hosts.map(host => [host.id, []]));
  for (const link of graph.links) {
    if (availableOnly && (!link.available ||
      !hosts.get(link.from).available ||
      !hosts.get(link.to).available)) continue;
    if (link.bandwidth < minimumBandwidth) continue;
    if (encryptionRequired && !link.encrypted) continue;
    map.get(link.from).push({ to: link.to, id: link.id,
      latencyMs: link.latencyMs });
    if (link.direction === "both") {
      map.get(link.to).push({ to: link.from,
        id: link.id, latencyMs: link.latencyMs });
    }
  }
  return Object.fromEntries([...map].map(([id, links]) => [id,
    links.sort((a, b) => a.to.localeCompare(b.to) ||
      a.id.localeCompare(b.id))]));
}
export function shortestRoute(raw, from, to, options = {}) {
  const graph = normalizeTopology(raw);
  const source = identifier(from);
  const destination = identifier(to);
  const adjacency = topologyAdjacency(graph, options);
  assert(Object.hasOwn(adjacency, source) &&
    Object.hasOwn(adjacency, destination), "E_TOPOLOGY_HOST",
    "Unknown topology endpoint");
  const distances = new Map(graph.hosts.map(host => [host.id, Infinity]));
  const previous = new Map();
  const visited = new Set();
  distances.set(source, 0);
  for (let count = 0; count < graph.hosts.length; count++) {
    const current = [...distances].filter(([id]) => !visited.has(id))
      .sort((a, b) => a[1] - b[1] ||
        a[0].localeCompare(b[0]))[0];
    if (!current || current[1] === Infinity) break;
    const [id, distance] = current;
    visited.add(id);
    if (id === destination) break;
    for (const link of adjacency[id]) {
      const candidate = distance + link.latencyMs;
      if (candidate < distances.get(link.to)) {
        distances.set(link.to, candidate);
        previous.set(link.to, { from: id, id: link.id });
      }
    }
  }
  if (distances.get(destination) === Infinity) {
    return { reachable: false, hosts: [], links: [], latencyMs: null };
  }
  const path = [destination];
  const links = [];
  let next = destination;
  while (next !== source) {
    const entry = previous.get(next);
    links.unshift(entry.id);
    path.unshift(entry.from);
    next = entry.from;
  }
  return { reachable: true, hosts: path, links,
    latencyMs: distances.get(destination) };
}
export function reachableHosts(raw, start, options = {}) {
  const graph = normalizeTopology(raw);
  const root = identifier(start);
  const adjacency = topologyAdjacency(graph, options);
  assert(Object.hasOwn(adjacency, root), "E_TOPOLOGY_HOST",
    "Unknown host");
  const seen = new Set([root]);
  const frontier = [root];
  while (frontier.length) {
    for (const link of adjacency[frontier.shift()]) {
      if (!seen.has(link.to)) {
        seen.add(link.to);
        frontier.push(link.to);
      }
    }
  }
  return [...seen].sort();
}
export function topologyComponents(raw, options = {}) {
  const graph = normalizeTopology(raw);
  const unvisited = new Set(graph.hosts.map(host => host.id));
  const groups = [];
  while (unvisited.size) {
    const id = [...unvisited].sort()[0];
    const nodes = reachableHosts(graph, id, options);
    for (const node of nodes) unvisited.delete(node);
    groups.push(nodes);
  }
  return groups;
}
export function singlePointsOfFailure(raw, options = {}) {
  const graph = normalizeTopology(raw);
  const original = topologyComponents(graph, options).length;
  const result = [];
  for (const host of graph.hosts) {
    const modified = {
      hosts: graph.hosts.map(item =>
        item.id === host.id ? { ...item, available: false } : item),
      links: graph.links,
    };
    const remaining = modified.hosts.filter(node => node.available);
    if (!remaining.length) continue;
    const groups = topologyComponents(modified, options)
      .filter(group => group.some(id =>
        remaining.some(node => node.id === id)));
    if (groups.length > original) {
      result.push({ host: host.id,
        componentsAfterFailure: groups.length });
    }
  }
  return result;
}
export function topologyDiagnostics(raw) {
  const graph = normalizeTopology(raw);
  const unencrypted = graph.links.filter(link =>
    link.available && !link.encrypted).map(link => link.id);
  const disabledHosts = graph.hosts.filter(node =>
    !node.available).map(node => node.id);
  const disabledLinks = graph.links.filter(link =>
    !link.available).map(link => link.id);
  const capacities = graph.hosts.map(host => host.capacity);
  return {
    hosts: graph.hosts.length,
    links: graph.links.length,
    zones: [...new Set(graph.hosts.map(host => host.zone))].sort(),
    unencrypted, disabledHosts, disabledLinks,
    totalCapacity: capacities.reduce((a, b) => a + b, 0),
    components: topologyComponents(graph).length,
    fingerprint: digest(graph),
    networkProbes: 0, deployed: false,
  };
}
export function placementCandidates(raw, requiredRole, requiredCapacity = 1) {
  const graph = normalizeTopology(raw);
  const role = identifier(requiredRole);
  const capacity = integer(requiredCapacity, 0, 1_000_000);
  return graph.hosts.filter(host =>
    host.available && host.roles.includes(role) &&
    host.capacity >= capacity)
    .sort((a, b) => b.capacity - a.capacity ||
      a.id.localeCompare(b.id));
}
export function simulateHostFailure(raw, hostId) {
  const graph = normalizeTopology(raw);
  const id = identifier(hostId);
  assert(graph.hosts.some(host => host.id === id),
    "E_TOPOLOGY_HOST", "Unknown failed host");
  const candidate = normalizeTopology({
    hosts: graph.hosts.map(host =>
      host.id === id ? { ...host, available: false } : host),
    links: graph.links,
  });
  return { hypothetical: true,
    failure: id, topology: candidate,
    diagnostics: topologyDiagnostics(candidate) };
}
