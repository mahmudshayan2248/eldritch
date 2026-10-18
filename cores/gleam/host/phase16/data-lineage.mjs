// Bounded source lineage DAG with independent entity identities and trust annotations.
import { assert, boundedArray, digest, identifier, integer,
  object, safeClone, text } from "./primitives.mjs";

export function normalizeAsset(raw) {
  object(raw, "lineage asset");
  const id = identifier(raw.id);
  const type = identifier(raw.type ?? "dataset");
  const revision = integer(raw.revision ?? 1, 1,
    Number.MAX_SAFE_INTEGER);
  const contentHash = text(raw.contentHash, 128);
  assert(/^[a-f0-9]{64}$/.test(contentHash), "E_ASSET_HASH",
    "Asset digest must be SHA-256");
  const createdAt = integer(raw.createdAt ?? 0, 0,
    Number.MAX_SAFE_INTEGER);
  const classifications = boundedArray(raw.classifications ?? [],
    16).map(identifier);
  return { id, type, revision, contentHash,
    createdAt, classifications,
    attributes: safeClone(object(raw.attributes ?? {})) };
}
export function normalizeTransform(raw) {
  object(raw);
  const id = identifier(raw.id);
  const algorithm = identifier(raw.algorithm);
  const inputs = boundedArray(raw.inputs, 32).map(identifier);
  const outputs = boundedArray(raw.outputs, 32).map(identifier);
  assert(inputs.length > 0 && outputs.length > 0, "E_LINEAGE_EDGE",
    "Transform requires input and output");
  assert(new Set(inputs).size === inputs.length &&
    new Set(outputs).size === outputs.length, "E_LINEAGE_DUP",
    "Duplicate transform endpoint");
  assert(inputs.every(v => !outputs.includes(v)), "E_LINEAGE_CYCLE",
    "Self-dependent transform");
  return { id, algorithm, inputs, outputs,
    at: integer(raw.at ?? 0, 0, Number.MAX_SAFE_INTEGER),
    parameters: safeClone(raw.parameters ?? null),
    approved: raw.approved === true };
}
export function normalizeLineage(raw) {
  object(raw, "lineage document");
  const assets = boundedArray(raw.assets ?? [], 1024).map(normalizeAsset);
  const transforms = boundedArray(raw.transforms ?? [],
    1024).map(normalizeTransform);
  const ids = new Set();
  for (const asset of assets) {
    assert(!ids.has(asset.id), "E_LINEAGE_DUP", "Duplicate asset id");
    ids.add(asset.id);
  }
  const jobs = new Set();
  for (const transform of transforms) {
    assert(!jobs.has(transform.id), "E_LINEAGE_DUP",
      "Duplicate transform id");
    jobs.add(transform.id);
    for (const endpoint of [...transform.inputs, ...transform.outputs]) {
      assert(ids.has(endpoint), "E_LINEAGE_MISSING",
        "Transform references unknown asset");
    }
  }
  const graph = { assets: assets.sort((a, b) =>
    a.id.localeCompare(b.id)), transforms: transforms.sort((a, b) =>
    a.id.localeCompare(b.id)) };
  topologicalAssets(graph);
  return graph;
}
export function topologicalAssets(raw) {
  const doc = raw.assets ? raw : normalizeLineage(raw);
  const ids = doc.assets.map(asset => asset.id);
  const edges = new Map(ids.map(id => [id, new Set()]));
  const indegree = new Map(ids.map(id => [id, 0]));
  for (const transform of doc.transforms) {
    for (const source of transform.inputs) {
      for (const destination of transform.outputs) {
        if (edges.get(source).has(destination)) continue;
        edges.get(source).add(destination);
        indegree.set(destination, indegree.get(destination) + 1);
      }
    }
  }
  const pending = ids.filter(id => indegree.get(id) === 0).sort();
  const order = [];
  while (pending.length) {
    const id = pending.shift();
    order.push(id);
    for (const next of edges.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) {
        pending.push(next);
        pending.sort();
      }
    }
  }
  assert(order.length === ids.length, "E_LINEAGE_CYCLE",
    "Lineage dependencies form a cycle");
  return order;
}
export function directSources(raw, assetId) {
  const doc = normalizeLineage(raw);
  const id = identifier(assetId);
  assert(doc.assets.some(asset => asset.id === id),
    "E_LINEAGE_ASSET", "Asset not found");
  const sources = new Set();
  for (const transform of doc.transforms.filter(job =>
    job.outputs.includes(id))) {
    for (const source of transform.inputs) sources.add(source);
  }
  return [...sources].sort();
}
export function allAncestors(raw, assetId) {
  const doc = normalizeLineage(raw);
  const visited = new Set();
  let frontier = [identifier(assetId)];
  while (frontier.length) {
    const next = frontier.shift();
    for (const source of directSources(doc, next)) {
      if (visited.has(source)) continue;
      visited.add(source);
      frontier.push(source);
    }
  }
  return [...visited].sort();
}
export function allDescendants(raw, assetId) {
  const doc = normalizeLineage(raw);
  const id = identifier(assetId);
  assert(doc.assets.some(asset => asset.id === id),
    "E_LINEAGE_ASSET", "Asset not found");
  const visited = new Set();
  const queue = [id];
  while (queue.length) {
    const current = queue.shift();
    for (const transform of doc.transforms.filter(job =>
      job.inputs.includes(current))) {
      for (const destination of transform.outputs) {
        if (visited.has(destination)) continue;
        visited.add(destination);
        queue.push(destination);
      }
    }
  }
  return [...visited].sort();
}
export function sourceAssets(raw) {
  const doc = normalizeLineage(raw);
  const produced = new Set(doc.transforms.flatMap(t => t.outputs));
  return doc.assets.filter(asset => !produced.has(asset.id));
}
export function sinkAssets(raw) {
  const doc = normalizeLineage(raw);
  const consumed = new Set(doc.transforms.flatMap(t => t.inputs));
  return doc.assets.filter(asset => !consumed.has(asset.id));
}
export function lineageEvidence(raw, assetId) {
  const doc = normalizeLineage(raw);
  const id = identifier(assetId);
  const asset = doc.assets.find(item => item.id === id);
  assert(asset !== undefined, "E_LINEAGE_ASSET", "Unknown asset");
  const ancestors = allAncestors(doc, id);
  const generators = doc.transforms.filter(job =>
    job.outputs.includes(id));
  const unapproved = doc.transforms.filter(job =>
    !job.approved && (job.outputs.includes(id) ||
      ancestors.some(source => job.outputs.includes(source))));
  return {
    id, currentHash: asset.contentHash,
    revision: asset.revision, ancestors,
    directSources: directSources(doc, id),
    generatingTransforms: generators.map(t => t.id),
    unapprovedTransforms: unapproved.map(t => t.id),
    verifiedGraph: true,
    cryptographicAuthority: false,
  };
}
export function assetBlastRadius(raw, assetId) {
  const doc = normalizeLineage(raw);
  const key = identifier(assetId);
  const affected = allDescendants(doc, key);
  const exposures = new Map();
  for (const id of affected) {
    const asset = doc.assets.find(a => a.id === id);
    for (const label of asset.classifications) {
      exposures.set(label, (exposures.get(label) ?? 0) + 1);
    }
  }
  return { source: key, affected,
    affectedCount: affected.length,
    classifications: Object.fromEntries([...exposures].sort(([a], [b]) =>
      a.localeCompare(b))) };
}
export function lineageDiagnostics(raw) {
  const doc = normalizeLineage(raw);
  const outputs = new Map();
  for (const job of doc.transforms) {
    for (const id of job.outputs) {
      if (!outputs.has(id)) outputs.set(id, []);
      outputs.get(id).push(job.id);
    }
  }
  const ambiguous = [...outputs].filter(([, jobs]) => jobs.length > 1)
    .map(([asset, transforms]) => ({ asset, transforms }));
  const unapproved = doc.transforms.filter(t => !t.approved).map(t => t.id);
  const sources = sourceAssets(doc);
  const sinks = sinkAssets(doc);
  return {
    assets: doc.assets.length,
    transforms: doc.transforms.length,
    roots: sources.map(a => a.id),
    sinks: sinks.map(a => a.id),
    multiplyProduced: ambiguous,
    unapproved,
    risk: ambiguous.length || unapproved.length ? "review" : "ok",
    fingerprint: digest(doc),
  };
}
export function addLineageAsset(raw, asset) {
  const doc = normalizeLineage(raw);
  doc.assets.push(normalizeAsset(asset));
  return normalizeLineage(doc);
}
export function addLineageTransform(raw, transform) {
  const doc = normalizeLineage(raw);
  doc.transforms.push(normalizeTransform(transform));
  return normalizeLineage(doc);
}
export function compareLineage(first, second) {
  const a = normalizeLineage(first);
  const b = normalizeLineage(second);
  const oldAssets = new Map(a.assets.map(row => [row.id, row]));
  const newAssets = new Map(b.assets.map(row => [row.id, row]));
  const added = b.assets.filter(row => !oldAssets.has(row.id))
    .map(row => row.id);
  const removed = a.assets.filter(row => !newAssets.has(row.id))
    .map(row => row.id);
  const changed = b.assets.filter(row => oldAssets.has(row.id) &&
    digest(oldAssets.get(row.id)) !== digest(row))
    .map(row => row.id);
  return {
    added, removed, changed,
    equal: digest(a) === digest(b),
    oldHash: digest(a), newHash: digest(b),
  };
}
