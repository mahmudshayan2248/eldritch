// Content-addressed, immutable, source-attributed observation memory.
// This is durable single-node storage, with verifiable bundle exchange between nodes.
import {
  mkdirSync, readdirSync, readFileSync, writeFileSync, openSync, closeSync, fsyncSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const MAX_RECORDS = 10_000;
const MAX_TITLE = 240;
const MAX_SUMMARY = 1200;
const MAX_SOURCE = 2048;
const HEX = /^[0-9a-f]{64}$/;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function requireText(value, field, maximum, nonempty = true) {
  if (typeof value !== "string" || value.length > maximum ||
      (nonempty && value.trim() === "")) {
    throw new Error("Invalid " + field);
  }
  return value;
}

export function validateHttpsURL(value, name = "source URL") {
  requireText(value, name, MAX_SOURCE);
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("Invalid " + name); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
      parsed.port || parsed.hash || !parsed.hostname || /\s/.test(value)) {
    throw new Error(name + " must be a standard HTTPS URL without credentials, ports or fragments");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal") ||
      hostname === "metadata.google.internal" ||
      /^\d+\.\d+\.\d+\.\d+$/.test(hostname) ||
      hostname.startsWith("[") || !hostname.includes(".")) {
    throw new Error("Source URL requires a public DNS hostname");
  }
  return parsed.toString();
}

export function normalizeObservation(source, raw) {
  if (!source || typeof source !== "object" || !raw || typeof raw !== "object") {
    throw new Error("Observation and source objects are required");
  }
  const url = validateHttpsURL(source.url);
  const sourceName = requireText(source.name, "source name", 128);
  const guid = requireText(String(raw.id ?? ""), "observation ID", 256);
  const title = requireText(String(raw.title ?? ""), "observation title", MAX_TITLE);
  const summary = requireText(String(raw.summary ?? ""), "summary", MAX_SUMMARY, false);
  const itemURL = requireText(String(raw.url ?? ""), "item URL", MAX_SOURCE, false);
  if (itemURL) {
    let target;
    try { target = new URL(itemURL); } catch { throw new Error("Invalid item URL"); }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      throw new Error("Unsafe item URL scheme");
    }
    if (target.username || target.password) throw new Error("Credentials in item URL");
  }
  const value = {
    version: 1,
    source: { name: sourceName, url },
    item: { id: guid, title, summary, url: itemURL },
  };
  return { ...value, hash: sha256(JSON.stringify(value)) };
}

export function validateRecord(record) {
  if (!record || typeof record !== "object" ||
      record.version !== 1 || !HEX.test(record.hash || "")) {
    throw new Error("Unsupported memory record");
  }
  const regenerated = normalizeObservation(record.source, record.item);
  if (regenerated.hash !== record.hash) {
    throw new Error("Memory record integrity mismatch");
  }
  if (!Number.isSafeInteger(record.observedAt) || record.observedAt < 0 ||
      typeof record.origin !== "string" || record.origin.length > 128 ||
      !record.origin.startsWith("eldritch-")) {
    throw new Error("Invalid observation provenance");
  }
  return {
    ...regenerated, observedAt: record.observedAt, origin: record.origin,
  };
}

function directoryFor(base) {
  return join(base, "memory", "observations");
}

function recordFile(base, hash) {
  if (!HEX.test(hash)) throw new Error("Invalid memory hash");
  return join(directoryFor(base), hash + ".json");
}

export function listRecords(base, limit = 200, afterHash = "") {
  if (afterHash && !HEX.test(afterHash)) throw new Error("Invalid memory cursor");
  const directory = directoryFor(base);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const names = readdirSync(directory).filter((name) => HEX.test(name.slice(0, -5)) &&
                                                    name.endsWith(".json"));
  if (names.length > MAX_RECORDS) {
    throw new Error("Memory capacity limit reached; archival is required");
  }
  return names.sort().filter((name) => !afterHash || name.slice(0, 64) > afterHash)
    .slice(0, Math.max(0, Math.min(limit, MAX_RECORDS)))
    .map((name) => validateRecord(JSON.parse(readFileSync(join(directory, name), "utf8"))));
}

export function storeRecord(base, raw, origin, observedAt = Date.now()) {
  const record = validateRecord({
    ...raw,
    observedAt,
    origin,
  });
  const directory = directoryFor(base);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = recordFile(base, record.hash);
  if (existsSync(file)) {
    validateRecord(JSON.parse(readFileSync(file, "utf8")));
    return { created: false, record };
  }
  // File-per-record is appropriate for a small prototype only, not a large cloud graph.
  if (readdirSync(directory).filter((name) => name.endsWith(".json")).length >= MAX_RECORDS) {
    throw new Error("Memory capacity limit reached");
  }
  let fd;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return { created: false, record };
    throw error;
  }
  try {
    writeFileSync(fd, JSON.stringify(record) + "\n", "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { created: true, record };
}

export function memoryStats(base) {
  const records = listRecords(base, MAX_RECORDS);
  return {
    observations: records.length,
    sources: new Set(records.map((item) => item.source.url)).size,
    distinctTitles: new Set(records.map((item) => item.item.title)).size,
  };
}

export function findRecords(base, phrase, limit = 50) {
  requireText(phrase, "search term", 128);
  const needle = phrase.toLowerCase();
  return listRecords(base, MAX_RECORDS)
    .filter(({ item }) => (item.title + " " + item.summary).toLowerCase().includes(needle))
    .slice(0, Math.max(1, Math.min(limit, 100)));
}
