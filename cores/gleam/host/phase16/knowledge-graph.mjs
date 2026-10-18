// Offline, typed knowledge graph with bounded inference and provenance.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";

export function normalizeEntity(raw) {
  object(raw, "entity");
  const id = identifier(raw.id);
  const kind = identifier(raw.kind ?? "concept");
  const labels = boundedArray(raw.labels ?? [], 32).map(v => text(v, 256));
  const attributes = safeClone(object(raw.attributes ?? {}));
  const createdAt = integer(raw.createdAt ?? 0, 0,
    Number.MAX_SAFE_INTEGER, "entity timestamp");
  return { id, kind, labels, attributes, createdAt };
}
export function normalizeRelation(raw) {
  object(raw, "relation");
  const id = identifier(raw.id);
  const from = identifier(raw.from);
  const to = identifier(raw.to);
  const kind = identifier(raw.kind);
  const confidence = raw.confidence ?? 1;
  assert(typeof confidence === "number" && Number.isFinite(confidence) &&
    confidence >= 0 && confidence <= 1, "E_CONFIDENCE",
    "Relation confidence out of bounds");
  const sources = boundedArray(raw.sources ?? [], 24).map(s =>
    text(s, 512));
  return { id, from, to, kind, confidence, sources,
    attributes: safeClone(object(raw.attributes ?? {})) };
}
export function normalizeKnowledge(raw) {
  object(raw, "knowledge graph");
  const entities = boundedArray(raw.entities ?? [], 1024).map(normalizeEntity);
  const relations = boundedArray(raw.relations ?? [], 2048).map(normalizeRelation);
  const nodes = new Set();
  const edges = new Set();
  for (const node of entities) {
    assert(!nodes.has(node.id), "E_KNOWLEDGE_DUP", "Duplicate entity");
    nodes.add(node.id);
  }
  for (const edge of relations) {
    assert(!edges.has(edge.id), "E_KNOWLEDGE_DUP", "Duplicate relation");
    assert(nodes.has(edge.from) && nodes.has(edge.to),
      "E_KNOWLEDGE_EDGE", "Relation references missing entity");
    edges.add(edge.id);
  }
  return { entities: entities.sort((a, b) => a.id.localeCompare(b.id)),
    relations: relations.sort((a, b) => a.id.localeCompare(b.id)) };
}
export function addEntity(raw, entity) {
  const graph = normalizeKnowledge(raw);
  const next = normalizeEntity(entity);
  assert(!graph.entities.some(node => node.id === next.id), "E_KNOWLEDGE_DUP",
    "Entity already exists");
  graph.entities.push(next);
  return normalizeKnowledge(graph);
}
export function addRelation(raw, relation) {
  const graph = normalizeKnowledge(raw);
  const next = normalizeRelation(relation);
  assert(!graph.relations.some(edge => edge.id === next.id),
    "E_KNOWLEDGE_DUP", "Relation already exists");
  assert(graph.entities.some(node => node.id === next.from) &&
    graph.entities.some(node => node.id === next.to), "E_KNOWLEDGE_EDGE",
    "Relation endpoint missing");
  graph.relations.push(next);
  return normalizeKnowledge(graph);
}
export function removeRelation(raw, id) {
  const graph = normalizeKnowledge(raw);
  const key = identifier(id);
  return normalizeKnowledge({ entities: graph.entities,
    relations: graph.relations.filter(edge => edge.id !== key) });
}
export function removeEntity(raw, id, cascade = false) {
  const graph = normalizeKnowledge(raw);
  const key = identifier(id);
  const linked = graph.relations.filter(edge =>
    edge.from === key || edge.to === key);
  assert(!linked.length || cascade, "E_KNOWLEDGE_LINK",
    "Entity has references; explicit cascade required");
  return normalizeKnowledge({
    entities: graph.entities.filter(entity => entity.id !== key),
    relations: graph.relations.filter(edge =>
      edge.from !== key && edge.to !== key),
  });
}
export function adjacency(raw, direction = "out") {
  const graph = normalizeKnowledge(raw);
  assert(["out", "in", "both"].includes(direction), "E_DIRECTION",
    "Invalid graph direction");
  const map = new Map(graph.entities.map(entity => [entity.id, []]));
  for (const edge of graph.relations) {
    if (direction !== "in") map.get(edge.from).push({
      node: edge.to, id: edge.id, kind: edge.kind,
      confidence: edge.confidence });
    if (direction !== "out") map.get(edge.to).push({
      node: edge.from, id: edge.id, kind: edge.kind,
      confidence: edge.confidence });
  }
  return Object.fromEntries([...map].sort(([a], [b]) =>
    a.localeCompare(b)).map(([key, rows]) => [
    key, rows.sort((a, b) => a.node.localeCompare(b.node) ||
      a.id.localeCompare(b.id)),
  ]));
}
export function neighbors(raw, id, options = {}) {
  const key = identifier(id);
  const graph = normalizeKnowledge(raw);
  assert(graph.entities.some(node => node.id === key), "E_KNOWLEDGE_NODE",
    "Unknown entity");
  const direction = options.direction ?? "both";
  const links = adjacency(graph, direction)[key];
  const kinds = options.kinds ?? null;
  if (kinds) boundedArray(kinds, 128);
  return links.filter(edge => kinds === null || kinds.includes(edge.kind));
}
export function breadthFirst(raw, root, maxDepth = 8) {
  const graph = normalizeKnowledge(raw);
  const origin = identifier(root);
  integer(maxDepth, 0, 32);
  const links = adjacency(graph, "both");
  assert(Object.hasOwn(links, origin), "E_KNOWLEDGE_NODE", "Unknown origin");
  const depth = new Map([[origin, 0]]);
  const previous = new Map();
  const queue = [origin];
  while (queue.length) {
    const current = queue.shift();
    if (depth.get(current) >= maxDepth) continue;
    for (const edge of links[current]) {
      if (depth.has(edge.node)) continue;
      depth.set(edge.node, depth.get(current) + 1);
      previous.set(edge.node, { node: current, edge: edge.id });
      queue.push(edge.node);
    }
  }
  return { visited: [...depth].sort((a, b) => a[1] - b[1] ||
    a[0].localeCompare(b[0])).map(([id, hops]) => ({ id, hops,
    via: previous.get(id) ?? null })) };
}
export function shortestPath(raw, source, destination) {
  const graph = normalizeKnowledge(raw);
  const start = identifier(source);
  const goal = identifier(destination);
  const links = adjacency(graph, "both");
  assert(Object.hasOwn(links, start) && Object.hasOwn(links, goal),
    "E_KNOWLEDGE_NODE", "Unknown graph endpoint");
  const visited = new Set([start]);
  const previous = new Map();
  const queue = [start];
  while (queue.length) {
    const current = queue.shift();
    if (current === goal) break;
    for (const edge of links[current]) {
      if (visited.has(edge.node)) continue;
      visited.add(edge.node);
      previous.set(edge.node, { parent: current, edge: edge.id });
      queue.push(edge.node);
    }
  }
  if (!visited.has(goal)) return null;
  const nodes = [goal];
  const edges = [];
  let current = goal;
  while (current !== start) {
    const row = previous.get(current);
    edges.unshift(row.edge);
    nodes.unshift(row.parent);
    current = row.parent;
  }
  return { nodes, edges, hops: edges.length };
}
export function connectedComponents(raw) {
  const graph = normalizeKnowledge(raw);
  const links = adjacency(graph, "both");
  const unvisited = new Set(graph.entities.map(e => e.id));
  const groups = [];
  while (unvisited.size) {
    const seed = [...unvisited].sort()[0];
    const reachable = breadthFirst(graph, seed, 32).visited.map(v => v.id);
    for (const id of reachable) unvisited.delete(id);
    groups.push(reachable.sort());
  }
  return groups.sort((a, b) => a[0].localeCompare(b[0]));
}
export function degreeCentrality(raw) {
  const graph = normalizeKnowledge(raw);
  const outgoing = adjacency(graph, "out");
  const incoming = adjacency(graph, "in");
  const divisor = Math.max(1, graph.entities.length - 1);
  return graph.entities.map(entity => ({
    id: entity.id,
    inDegree: incoming[entity.id].length,
    outDegree: outgoing[entity.id].length,
    score: (incoming[entity.id].length +
      outgoing[entity.id].length) / divisor,
  })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
export function reachableRelations(raw, root, depth = 2) {
  const graph = normalizeKnowledge(raw);
  const reached = new Set(breadthFirst(graph, root, depth).visited
    .map(item => item.id));
  return graph.relations.filter(edge => reached.has(edge.from) &&
    reached.has(edge.to));
}
export function filterEntities(raw, options = {}) {
  const graph = normalizeKnowledge(raw);
  object(options);
  const kinds = options.kinds === undefined ? null :
    boundedArray(options.kinds, 128);
  const label = options.label === undefined ? null :
    text(options.label, 256).toLocaleLowerCase("en");
  return graph.entities.filter(entity =>
    (kinds === null || kinds.includes(entity.kind)) &&
    (label === null || entity.labels.some(item =>
      item.toLocaleLowerCase("en").includes(label))));
}
export function relationEvidence(raw, id) {
  const graph = normalizeKnowledge(raw);
  const target = identifier(id);
  const relation = graph.relations.find(edge => edge.id === target);
  assert(relation !== undefined, "E_KNOWLEDGE_EDGE", "Relation not found");
  return {
    id: relation.id, from: relation.from, to: relation.to,
    kind: relation.kind, confidence: relation.confidence,
    sources: relation.sources,
    hasProvenance: relation.sources.length > 0,
  };
}
export function graphDiagnostics(raw) {
  const graph = normalizeKnowledge(raw);
  const nodes = graph.entities.length;
  const links = graph.relations.length;
  const components = connectedComponents(graph);
  const provenanceGaps = graph.relations
    .filter(edge => edge.sources.length === 0).map(edge => edge.id);
  const selfLoops = graph.relations
    .filter(edge => edge.from === edge.to).map(edge => edge.id);
  const isolated = graph.entities.filter(node =>
    !graph.relations.some(edge =>
      edge.from === node.id || edge.to === node.id)).map(node => node.id);
  return {
    nodes, links, components: components.length,
    componentSizes: components.map(group => group.length),
    selfLoops, isolated, provenanceGaps,
    density: nodes > 1 ? links / (nodes * (nodes - 1)) : 0,
    digest: digest(graph),
  };
}
export function confidencePath(raw, nodes) {
  const graph = normalizeKnowledge(raw);
  const path = boundedArray(nodes, 64).map(identifier);
  if (!path.length) return { exists: false, confidence: 0, edges: [] };
  const edges = [];
  let confidence = 1;
  for (let i = 1; i < path.length; i++) {
    const candidates = graph.relations.filter(edge =>
      edge.from === path[i - 1] && edge.to === path[i]);
    candidates.sort((a, b) => b.confidence - a.confidence ||
      a.id.localeCompare(b.id));
    if (!candidates.length) return {
      exists: false, confidence: 0, edges: [],
    };
    edges.push(candidates[0].id);
    confidence *= candidates[0].confidence;
  }
  return { exists: true, confidence, edges };
}
export function mergeKnowledge(left, right) {
  const a = normalizeKnowledge(left);
  const b = normalizeKnowledge(right);
  const entities = new Map(a.entities.map(e => [e.id, e]));
  const relations = new Map(a.relations.map(e => [e.id, e]));
  const collisions = [];
  for (const item of b.entities) {
    if (entities.has(item.id) &&
      digest(entities.get(item.id)) !== digest(item)) {
      collisions.push({ type: "entity", id: item.id });
    } else entities.set(item.id, item);
  }
  for (const item of b.relations) {
    if (relations.has(item.id) &&
      digest(relations.get(item.id)) !== digest(item)) {
      collisions.push({ type: "relation", id: item.id });
    } else relations.set(item.id, item);
  }
  if (collisions.length) return { merged: false, collisions };
  return { merged: true, collisions: [],
    graph: normalizeKnowledge({
      entities: [...entities.values()], relations: [...relations.values()],
    }) };
}
