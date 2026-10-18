// Pure memory catalog, retrieval/ranking and retention previews.
// No disk access and no irreversible deletion; summaries always retain provenance.
import { assert, boundedArray, digest, identifier, integer,
  object, safeClone, text } from "./primitives.mjs";
import { jaccardSimilarity, tokenizeText } from "./text-analysis.mjs";

const LEVELS = new Set(["public", "internal", "confidential", "restricted"]);
export function normalizeMemory(raw) {
  object(raw, "memory record");
  const id = identifier(raw.id);
  const kind = identifier(raw.kind ?? "observation");
  const title = text(raw.title ?? "", 512);
  const body = text(raw.body ?? "");
  const createdAt = integer(raw.createdAt, 0, Number.MAX_SAFE_INTEGER);
  const lastAccessedAt = integer(raw.lastAccessedAt ?? createdAt,
    createdAt, Number.MAX_SAFE_INTEGER);
  const expiresAt = raw.expiresAt === undefined || raw.expiresAt === null ?
    null : integer(raw.expiresAt, createdAt, Number.MAX_SAFE_INTEGER);
  const importance = integer(raw.importance ?? 50, 0, 100);
  const level = raw.level ?? "internal";
  assert(LEVELS.has(level), "E_MEMORY_LEVEL",
    "Unknown memory classification");
  const source = text(raw.source ?? "unknown", 512);
  const tags = boundedArray(raw.tags ?? [], 64).map(identifier);
  return { id, kind, title, body, createdAt, lastAccessedAt,
    expiresAt, importance, level, source, tags,
    contentHash: digest({ title, body, source }) };
}
export function normalizeMemoryBank(raw) {
  const rows = boundedArray(raw, 512).map(normalizeMemory);
  const ids = new Set();
  for (const row of rows) {
    assert(!ids.has(row.id), "E_MEMORY_DUP", "Duplicate memory id");
    ids.add(row.id);
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}
export function memoryStats(raw, now = 0) {
  const items = normalizeMemoryBank(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  const levels = Object.fromEntries([...LEVELS].map(l => [l, 0]));
  const expired = [];
  const sources = new Set();
  let totalChars = 0;
  for (const entry of items) {
    levels[entry.level]++;
    if (entry.expiresAt !== null && entry.expiresAt <= at) {
      expired.push(entry.id);
    }
    sources.add(entry.source);
    totalChars += entry.title.length + entry.body.length;
  }
  return {
    records: items.length, levels,
    expired, expiredCount: expired.length,
    sources: sources.size, totalChars,
    fingerprint: digest(items),
  };
}
export function memoryScore(record, query, now, options = {}) {
  const memory = normalizeMemory(record);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  object(options);
  const freshnessHalfLife = integer(options.halfLifeMs ?? 86_400_000,
    60_000, 31_536_000_000);
  const elapsed = Math.max(0, at - memory.createdAt);
  const freshness = 2 ** (-elapsed / freshnessHalfLife);
  const semantic = jaccardSimilarity(memory.title + " " + memory.body,
    text(query, 2048));
  const importance = memory.importance / 100;
  const combined = semantic * 0.65 + freshness * 0.2 +
    importance * 0.15;
  return {
    score: combined,
    semantic, freshness, importance,
    expired: memory.expiresAt !== null && memory.expiresAt <= at,
    id: memory.id,
  };
}
export function retrieveMemory(raw, query, now, options = {}) {
  const bank = normalizeMemoryBank(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  object(options);
  const limit = integer(options.limit ?? 10, 1, 100);
  const levels = options.levels === undefined ?
    ["public", "internal"] :
    boundedArray(options.levels, 4);
  assert(levels.every(level => LEVELS.has(level)), "E_MEMORY_LEVEL",
    "Invalid retrieval classification");
  const matches = bank.filter(item => levels.includes(item.level))
    .map(item => ({ ...memoryScore(item, query, at, options),
      item })).filter(row => !row.expired);
  return matches.sort((a, b) => b.score - a.score ||
    a.id.localeCompare(b.id)).slice(0, limit)
    .map(({ item, ...score }) => ({
      ...score,
      title: item.title,
      body: item.body,
      source: item.source,
      level: item.level,
    }));
}
export function retentionPreview(raw, now, options = {}) {
  const bank = normalizeMemoryBank(raw);
  const at = integer(now, 0, Number.MAX_SAFE_INTEGER);
  object(options);
  const olderThanMs = integer(options.olderThanMs ?? 30 * 86_400_000,
    0, 3_153_600_000_000);
  const minimumImportance = integer(options.minimumImportance ?? 50,
    0, 100);
  const expired = [];
  const candidates = [];
  const preserved = [];
  for (const item of bank) {
    if (item.expiresAt !== null && item.expiresAt <= at) {
      expired.push(item.id);
    } else if (at - item.lastAccessedAt >= olderThanMs &&
      item.importance < minimumImportance) {
      candidates.push(item.id);
    } else preserved.push(item.id);
  }
  return {
    expired, candidates, preserved,
    readOnly: true, deleted: 0, automaticDeletion: false,
  };
}
export function duplicateMemory(raw) {
  const bank = normalizeMemoryBank(raw);
  const map = new Map();
  for (const item of bank) {
    if (!map.has(item.contentHash)) map.set(item.contentHash, []);
    map.get(item.contentHash).push(item.id);
  }
  return [...map].filter(([, ids]) => ids.length > 1)
    .map(([contentHash, ids]) => ({ contentHash, ids }));
}
export function memoryCoverage(raw, tags) {
  const bank = normalizeMemoryBank(raw);
  const wanted = boundedArray(tags, 128).map(identifier);
  return wanted.map(tag => ({
    tag, records: bank.filter(item => item.tags.includes(tag)).length,
    sourced: [...new Set(bank.filter(item =>
      item.tags.includes(tag)).map(item => item.source))].length,
  }));
}
export function memoryTimeline(raw, bucketMs = 86_400_000) {
  const bank = normalizeMemoryBank(raw);
  const width = integer(bucketMs, 60_000, 31_536_000_000);
  const map = new Map();
  for (const item of bank) {
    const bucket = Math.floor(item.createdAt / width) * width;
    map.set(bucket, (map.get(bucket) ?? 0) + 1);
  }
  return [...map].sort(([a], [b]) => a - b)
    .map(([at, count]) => ({ at, count }));
}
export function memoryPrivacyReview(raw) {
  const bank = normalizeMemoryBank(raw);
  const restricted = bank.filter(item => item.level === "restricted");
  const confidential = bank.filter(item => item.level === "confidential");
  const unknownSource = bank.filter(item => item.source === "unknown");
  return {
    restrictedCount: restricted.length,
    confidentialCount: confidential.length,
    unknownSourceCount: unknownSource.length,
    needsReview: restricted.length > 0 ||
      unknownSource.length > 0,
    unrestrictedExportPermitted: false,
    details: { restrictedIds: restricted.map(item => item.id),
      unknownSourceIds: unknownSource.map(item => item.id) },
  };
}
export function compareMemoryBanks(first, second) {
  const a = normalizeMemoryBank(first);
  const b = normalizeMemoryBank(second);
  const old = new Map(a.map(item => [item.id, item]));
  const next = new Map(b.map(item => [item.id, item]));
  return {
    created: [...next.keys()].filter(id => !old.has(id)),
    missing: [...old.keys()].filter(id => !next.has(id)),
    changed: [...next].filter(([id, item]) => old.has(id) &&
      old.get(id).contentHash !== item.contentHash)
      .map(([id]) => id),
    same: digest(a) === digest(b),
  };
}
export function previewMemoryMerge(first, second) {
  const a = normalizeMemoryBank(first);
  const b = normalizeMemoryBank(second);
  const map = new Map(a.map(item => [item.id, item]));
  const collisions = [];
  for (const item of b) {
    if (map.has(item.id) &&
      digest(map.get(item.id)) !== digest(item)) {
      collisions.push(item.id);
    } else map.set(item.id, item);
  }
  return collisions.length ? {
    merged: false, collisions,
    result: null, writePerformed: false,
  } : {
    merged: true, collisions: [],
    result: normalizeMemoryBank([...map.values()]),
    writePerformed: false,
  };
}
