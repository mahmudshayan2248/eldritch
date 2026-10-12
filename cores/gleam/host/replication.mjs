// Authenticated offline memory bundles. This is NOT live multi-writer database replication.
// Import is explicit and does not execute any content. All records are revalidated.
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dataDirectory, readIdentity, withExclusive } from "./store.mjs";
import { listRecords, storeRecord, validateRecord } from "./memory.mjs";

const MAX_IMPORT_BYTES = 1024 * 1024;
const MAX_EXPORT = 100;

function syncSecret() {
  const key = process.env.ELDRITCH_SYNC_KEY;
  if (typeof key !== "string" || key.length < 32) {
    throw new Error("ELDRITCH_SYNC_KEY must contain at least 32 characters");
  }
  return key;
}

function signature(data) {
  return createHmac("sha256", syncSecret()).update(JSON.stringify(data)).digest("hex");
}

export function createBundle(directory = dataDirectory(), maxRecords = MAX_EXPORT, afterHash = "") {
  const identity = readIdentity(directory);
  const records = listRecords(directory, Math.min(MAX_EXPORT, Math.max(0, maxRecords)), afterHash);
  const payload = {
    protocol: "eldritch-memory/1",
    sender: identity.id,
    exportedAt: Date.now(),
    records,
    cursor: records.length ? records[records.length - 1].hash : afterHash,
  };
  return { payload, signature: signature(payload) };
}

export function verifyBundle(bundle) {
  if (!bundle || typeof bundle !== "object" || typeof bundle.signature !== "string" ||
      !/^[a-f0-9]{64}$/.test(bundle.signature)) {
    throw new Error("Invalid signed bundle");
  }
  const payload = bundle.payload;
  if (!payload || payload.protocol !== "eldritch-memory/1" ||
      !Array.isArray(payload.records) || payload.records.length > MAX_EXPORT ||
      typeof payload.sender !== "string" || payload.sender.length > 128 ||
      !payload.sender.startsWith("eldritch-") ||
      !Number.isSafeInteger(payload.exportedAt)) {
    throw new Error("Unsupported memory bundle schema");
  }
  const expected = Buffer.from(signature(payload), "hex");
  const received = Buffer.from(bundle.signature, "hex");
  if (!timingSafeEqual(expected, received)) {
    throw new Error("Memory bundle signature verification failed");
  }
  return payload.records.map(validateRecord);
}

export function importBundle(directory, bundle) {
  if (Buffer.byteLength(JSON.stringify(bundle)) > MAX_IMPORT_BYTES) {
    throw new Error("Memory bundle exceeds size limit");
  }
  const records = verifyBundle(bundle);
  return withExclusive(directory, () => {
    let added = 0;
    for (const record of records) {
      if (storeRecord(directory, record, record.origin, record.observedAt).created) {
        added++;
      }
    }
    return { accepted: records.length, added, duplicates: records.length - added };
  });
}

export function exportFile(directory, filepath, afterHash = "") {
  const bundle = createBundle(directory, MAX_EXPORT, afterHash);
  writeFileSync(filepath, JSON.stringify(bundle, null, 2) + "\n",
                { encoding: "utf8", flag: "wx", mode: 0o600 });
  return { file: filepath, records: bundle.payload.records.length,
           nextCursor: bundle.payload.cursor };
}

export function importFile(directory, filepath) {
  const buffer = readFileSync(filepath);
  if (buffer.byteLength > MAX_IMPORT_BYTES) {
    throw new Error("Memory bundle exceeds size limit");
  }
  let bundle;
  try { bundle = JSON.parse(buffer.toString("utf8")); }
  catch { throw new Error("Memory bundle is not valid JSON"); }
  return importBundle(directory, bundle);
}
