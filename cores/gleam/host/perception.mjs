// Opt-in perception registry and bounded HTTPS JSON feed transport.
// No generic crawling: only operator-approved HTTPS JSON Feed and GitHub release APIs.
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { validateHttpsURL } from "./memory.mjs";
import { assertRunning } from "./resilience-state.mjs";

const FORMATS = new Set(["jsonfeed", "github-releases"]);
const MIN_INTERVAL = 300_000;
const MAX_SOURCES = 32;
const MAX_BYTES = 256 * 1024;
const MAX_ITEMS = 25;

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function registryFile(directory) {
  return join(directory, "approved-sources.json");
}

function readRegistry(directory) {
  const path = registryFile(directory);
  if (!existsSync(path)) return { schema: 1, sources: [] };
  const doc = readJsonFile(path, "Approved source registry");
  if (doc.schema !== 1 || !Array.isArray(doc.sources) || doc.sources.length > MAX_SOURCES) {
    throw new Error("Unsupported source registry format");
  }
  return doc;
}

export function listSources(directory = dataDirectory()) {
  return readRegistry(directory).sources;
}

export function registerSource(directory, name, url, format, intervalMs = 900_000) {
  const normalized = validateHttpsURL(url);
  if (typeof name !== "string" || !name.trim() || name.length > 128 ||
      !FORMATS.has(format) || !Number.isSafeInteger(intervalMs) ||
      intervalMs < MIN_INTERVAL || intervalMs > 86_400_000) {
    throw new Error("Invalid source name, format, or interval (minimum five minutes)");
  }
  if (format === "github-releases") {
    const target = new URL(normalized);
    if (target.hostname !== "api.github.com" ||
        !/^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/?$/.test(target.pathname)) {
      throw new Error("GitHub release sources must use api.github.com/repos/OWNER/REPO/releases");
    }
  }
  return withExclusive(directory, () => {
    assertRunning(directory, "register-source");
    const doc = readRegistry(directory);
    if (doc.sources.length >= MAX_SOURCES) throw new Error("Source registry is full");
    if (doc.sources.some((item) => item.url === normalized)) {
      throw new Error("Source already registered");
    }
    const source = {
      id: digest(normalized).slice(0, 24),
      name, url: normalized, format, intervalMs,
      enabled: false, nextDueMs: Date.now(), checkedAt: null,
      etag: null, lastModified: null, lastError: null,
    };
    doc.sources.push(source);
    writeAtomicJSON(registryFile(directory), doc);
    return source;
  });
}

export function setSourceEnabled(directory, id, enabled) {
  return withExclusive(directory, () => {
    if (enabled) assertRunning(directory, "enable-source");
    const doc = readRegistry(directory);
    const source = doc.sources.find((item) => item.id === id);
    if (!source) throw new Error("Unknown source ID");
    source.enabled = Boolean(enabled);
    if (source.enabled) source.nextDueMs = Date.now();
    writeAtomicJSON(registryFile(directory), doc);
    return source;
  });
}

export function reserveDue(directory, now = Date.now(), limit = 2, minimumIntervalMs = 300_000) {
  if (!Number.isSafeInteger(minimumIntervalMs) ||
      minimumIntervalMs < MIN_INTERVAL || minimumIntervalMs > 3_600_000) {
    throw new Error("Invalid evolution observation interval");
  }
  return withExclusive(directory, () => {
    assertRunning(directory, "reserve-approved-source");
    const doc = readRegistry(directory);
    const due = doc.sources.filter((source) =>
      source.enabled && source.nextDueMs <= now)
      .sort((a, b) => a.nextDueMs - b.nextDueMs)
      .slice(0, Math.max(0, Math.min(3, limit)));
    for (const source of due) {
      // Reserve in durable state BEFORE performing network I/O. If the
      // process crashes, the source is retried after one interval.
      source.nextDueMs = now + Math.max(source.intervalMs, minimumIntervalMs);
    }
    if (due.length) writeAtomicJSON(registryFile(directory), doc);
    return due.map((source) => ({ ...source }));
  });
}

export function markSourceStatus(directory, id, { status, etag, lastModified }) {
  return withExclusive(directory, () => {
    // Allow a terminal status for an in-flight request only if operation is still enabled.
    assertRunning(directory, "record-source-response");
    const doc = readRegistry(directory);
    const source = doc.sources.find((item) => item.id === id);
    if (!source) throw new Error("Unknown source ID");
    source.checkedAt = Date.now();
    source.lastError = status === "ok" || status === "not-modified"
      ? null : String(status).slice(0, 160);
    if (source.lastError === null) {
      if (typeof etag === "string" && etag.length <= 200) source.etag = etag;
      if (typeof lastModified === "string" && lastModified.length <= 100) {
        source.lastModified = lastModified;
      }
    }
    writeAtomicJSON(registryFile(directory), doc);
    return source;
  });
}

function publicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const octets = ip.split(".").map(Number);
  const integer = octets.reduce((sum, part) => ((sum << 8) | part) >>> 0, 0);
  const deny = [
    [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10],
    [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12],
    [0xc0000000, 24], [0xc0000200, 24], [0xc0a80000, 16],
    [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24],
    [0xe0000000, 4], [0xf0000000, 4],
  ];
  return !deny.some(([start, bits]) => {
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return (integer & mask) >>> 0 === (start & mask) >>> 0;
  });
}

export async function secureFetch(source, { timeoutMs = 8_000 } = {}) {
  const parsed = new URL(validateHttpsURL(source.url));
  // This prototype uses IPv4 only; it fails closed for IPv6-only feeds.
  const answers = await dns.lookup(parsed.hostname, { all: true, family: 4 });
  if (!answers.length || answers.some((a) => !publicIPv4(a.address))) {
    throw new Error("Source DNS resolved to an unsafe/private destination");
  }
  const selected = answers[0].address;
  const headers = {
    "accept": "application/feed+json,application/json",
    "user-agent": "ELDRITCH/0.2 (operator-approved-feed-client)",
    "accept-encoding": "identity",
    "connection": "close",
  };
  if (source.etag) headers["if-none-match"] = source.etag;
  if (source.lastModified) headers["if-modified-since"] = source.lastModified;
  return new Promise((resolve, reject) => {
    const req = https.request(parsed, {
      method: "GET",
      headers,
      timeout: timeoutMs,
      maxHeaderSize: 16 * 1024,
      lookup(_hostname, _options, callback) {
        callback(null, selected, 4);
      },
    }, (response) => {
      const metadata = {
        etag: response.headers.etag ?? null,
        lastModified: response.headers["last-modified"] ?? null,
      };
      if (response.statusCode === 304) {
        response.resume();
        resolve({ modified: false, text: "", ...metadata });
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error("Approved source HTTP status " + response.statusCode));
        return;
      }
      if (Number(response.headers["content-length"]) > MAX_BYTES) {
        response.destroy(new Error("Feed exceeded byte limit"));
        return;
      }
      let bytes = 0;
      const chunks = [];
      response.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          response.destroy(new Error("Feed exceeded byte limit"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        resolve({ modified: true, text: Buffer.concat(chunks).toString("utf8"), ...metadata });
      });
      response.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Source request timed out")));
    req.on("error", reject);
    req.end();
  });
}

function readable(value, max) {
  if (typeof value !== "string") return "";
  return value.slice(0, max).trim();
}

export function parseItems(source, responseText) {
  if (typeof responseText !== "string" || Buffer.byteLength(responseText) > MAX_BYTES) {
    throw new Error("Feed is too large");
  }
  let document;
  try { document = JSON.parse(responseText); }
  catch { throw new Error("Feed does not contain valid JSON"); }
  let items;
  if (source.format === "jsonfeed") {
    if (!document || typeof document !== "object" || !Array.isArray(document.items)) {
      throw new Error("Invalid JSON Feed document");
    }
    items = document.items.map((item) => ({
      id: String(item?.id ?? ""),
      title: readable(item?.title, 240),
      url: readable(item?.url ?? item?.external_url, 2048),
      summary: readable(item?.summary ?? item?.content_text, 1200),
    }));
  } else if (source.format === "github-releases") {
    if (!Array.isArray(document) || new URL(source.url).hostname !== "api.github.com") {
      throw new Error("GitHub release source must use a GitHub API URL");
    }
    items = document.map((item) => ({
      id: String(item?.id ?? ""),
      title: readable(item?.name ?? item?.tag_name, 240),
      url: readable(item?.html_url, 2048),
      summary: readable(item?.body, 1200),
    }));
  } else {
    throw new Error("Unknown source format");
  }
  return items.filter((item) => item.id && item.title).slice(0, MAX_ITEMS);
}
