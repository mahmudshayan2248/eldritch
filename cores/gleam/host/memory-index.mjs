// Rebuildable deterministic index. Immutable observations remain authoritative;
// stale or corrupt indexes never silently substitute unverifiable knowledge.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { listRecords } from "./memory.mjs";
import { readIdentity, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { assertRunning } from "./resilience-state.mjs";

const file = dir => join(dir, "memory-index.json");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function terms(text) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,48}/gu) ?? [])].sort().slice(0, 128);
}

function derive(dir) {
  const records = listRecords(dir, 10000);
  const postings = Object.create(null);
  const groups = new Map();
  let count = 0;
  for (const record of records) {
    for (const term of terms(record.item.title + " " + record.item.summary)) {
      if (++count > 250000) throw Error("Memory index posting capacity reached");
      (postings[term] ??= []).push(record.hash);
    }
    const key = JSON.stringify([record.source.url, record.item.id]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  if (Object.keys(postings).length > 50000) throw Error("Memory index term capacity reached");
  const relationships = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.observedAt - b.observedAt || a.hash.localeCompare(b.hash));
    for (let i = 1; i < group.length; i++) relationships.push({
      type: "observed_revision", from: group[i - 1].hash, to: group[i].hash,
      source: group[i].source.url, itemId: group[i].item.id,
    });
  }
  relationships.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { schema: 1, identity: readIdentity(dir).id, fingerprint: hash(records),
    documents: records.length, postings, relationships };
}

function load(dir) {
  if (!existsSync(file(dir))) throw Error("Memory index missing; run memory index");
  if (statSync(file(dir)).size > 32 * 1024 * 1024) throw Error("Memory index byte limit exceeded");
  const state = readJsonFile(file(dir), "Memory index");
  if (!state || typeof state !== "object") throw Error("Invalid memory index");
  const { digest, ...body } = state;
  if (digest !== hash(body)) throw Error("Memory index integrity mismatch");
  // Verify the complete deterministic projection, including provenance. This
  // deliberately favors trust over search speed at the current 10k-record cap.
  if (digest !== hash(derive(dir))) throw Error("Memory index stale or inconsistent; rebuild required");
  return body;
}

export function rebuildMemoryIndex(dir) {
  return withExclusive(dir, () => {
    assertRunning(dir, "rebuild-memory-index");
    const body = derive(dir);
    const state = { ...body, digest: hash(body) };
    if (Buffer.byteLength(JSON.stringify(state, null, 2) + "\n") > 32 * 1024 * 1024)
      throw Error("Memory index byte limit exceeded");
    writeAtomicJSON(file(dir), state);
    return { documents: body.documents, terms: Object.keys(body.postings).length,
      relationships: body.relationships.length, fingerprint: body.fingerprint };
  });
}

export function memoryIndexStatus(dir) {
  if (!existsSync(file(dir))) return { indexed: false };
  const index = load(dir);
  return { indexed: true, verified: true, documents: index.documents,
    terms: Object.keys(index.postings).length, relationships: index.relationships.length };
}

export function retrieveMemory(dir, query, limit = 10) {
  if (typeof query !== "string" || !query.trim() || query.length > 128 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error("Invalid indexed memory query");
  const index = load(dir);
  const tokens = terms(query);
  const matches = tokens.length ? tokens.map(token => new Set(index.postings[token] ?? [])) : [];
  const hashes = matches.length ? [...matches[0]].filter(id => matches.every(set => set.has(id))) : [];
  const records = new Map(listRecords(dir, 10000).map(record => [record.hash, record]));
  return hashes.slice(0, limit).map(id => ({ record: records.get(id),
    relationships: index.relationships.filter(edge => edge.from === id || edge.to === id).slice(0, 20) }));
}

export function memoryContext(dir, at) {
  if (!existsSync(file(dir))) return null;
  if (!Number.isSafeInteger(at) || at < 0) throw Error("Invalid memory context timestamp");
  const index = load(dir);
  const records = listRecords(dir, 10000).filter(record => record.observedAt <= at)
    .sort((a, b) => b.observedAt - a.observedAt || a.hash.localeCompare(b.hash)).slice(0, 3);
  const ids = new Set(records.map(record => record.hash));
  return { fingerprint: index.fingerprint,
    observations: records.map(({ hash, source, item, observedAt, origin }) =>
      ({ hash, source, title: item.title, observedAt, origin })),
    relationships: index.relationships.filter(edge => ids.has(edge.from) && ids.has(edge.to)).slice(0, 20) };
}
