// Journal-backed, bounded local event outbox. Delivery is at least once;
// mesh idempotency keys make replay safe across the submit/ack crash window.
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJournal, readIdentity, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { submitJob } from "./mesh-state.mjs";

const path = dir => join(dir, "event-outbox.json");
const MAX_RECORDS = 256;
const ZERO = "0".repeat(64);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function load(dir) {
  const identity = readIdentity(dir);
  if (!existsSync(path(dir))) {
    if (identity.eventOutboxRequired) throw Error("Required event outbox missing; restore verified backup");
    return { schema: 1, identity: identity.id, cursor: 0, records: [] };
  }
  const state = readJsonFile(path(dir), "Event outbox");
  if (state.schema !== 1 || state.identity !== identity.id ||
      !Number.isSafeInteger(state.cursor) || state.cursor < 0 ||
      !Array.isArray(state.records) || state.records.length > MAX_RECORDS ||
      !Number.isSafeInteger(state.checkpoint ?? 0) || (state.checkpoint ?? 0) < 0 ||
      state.records.length !== state.cursor - (state.checkpoint ?? 0)) throw Error("Invalid event outbox");
  const journal = readJournal(dir);
  const checkRecord = (record, sequence, archived = false) => {
    const event = journal[sequence - 1];
    if (!event || record.sequence !== sequence || record.eventId !== event.id ||
        record.key !== `event:${identity.id}:${event.id}` ||
        !["pending", "acknowledged"].includes(record.state) ||
        (record.state === "acknowledged" && typeof record.jobId !== "string") ||
        (record.eventHash !== undefined && record.eventHash !== hash(event)) ||
        (archived && (record.state !== "acknowledged" || record.eventHash !== hash(event)))) {
      throw Error("Event outbox replay integrity mismatch");
    }
  };
  const archives = state.archives ?? [];
  if (!Array.isArray(archives) || archives.length > 16) throw Error("Invalid event archives");
  let checkpoint = 0;
  let previous = ZERO;
  for (const [index, archive] of archives.entries()) {
    const { digest, ...body } = archive;
    if (body.number !== index + 1 || body.previous !== previous || digest !== hash(body) ||
        !Array.isArray(body.records) || !body.records.length || body.records.length > MAX_RECORDS ||
        body.start !== checkpoint + 1 || body.end !== checkpoint + body.records.length) {
      throw Error("Event archive integrity mismatch");
    }
    body.records.forEach((record, offset) => checkRecord(record, checkpoint + offset + 1, true));
    checkpoint = body.end;
    previous = digest;
  }
  if (checkpoint !== (state.checkpoint ?? 0) || previous !== (state.archiveHead ?? ZERO))
    throw Error("Event checkpoint integrity mismatch");
  state.records.forEach((record, index) => checkRecord(record, checkpoint + index + 1));
  return state;
}

function save(dir, state) {
  writeAtomicJSON(path(dir), state);
  const identity = readIdentity(dir);
  if (!identity.eventOutboxRequired) writeAtomicJSON(join(dir, "identity.json"),
    { ...identity, eventOutboxRequired: true });
}

export function captureEvents(dir) {
  return withExclusive(dir, () => {
    assertRunning(dir, "capture-event-deliveries");
    const state = load(dir);
    const journal = readJournal(dir);
    const batch = journal.slice(state.cursor, state.cursor + MAX_RECORDS - state.records.length);
    for (const event of batch) {
      state.records.push({ sequence: event.seq, eventId: event.id,
        key: `event:${state.identity}:${event.id}`, eventHash: hash(event), state: "pending", jobId: null });
    }
    const captured = batch.length;
    state.cursor += captured;
    save(dir, state);
    return { captured, pending: state.records.filter(row => row.state === "pending").length };
  });
}

export function deliveryStatus(dir) {
  const state = load(dir);
  return { cursor: state.cursor, capacity: MAX_RECORDS,
    checkpoint: state.checkpoint ?? 0, archives: (state.archives ?? []).length,
    backlog: readJournal(dir).length - state.cursor,
    pending: state.records.filter(row => row.state === "pending").length,
    acknowledged: state.records.filter(row => row.state === "acknowledged").length };
}

export function deliverEvents(dir, limit = 16) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) throw Error("Delivery limit must be 1–64");
  captureEvents(dir);
  const pending = load(dir).records.filter(row => row.state === "pending").slice(0, limit);
  let acknowledged = 0;
  for (const record of pending) {
    const event = readJournal(dir)[record.sequence - 1];
    // Only deterministic event metadata enters this allowlisted workload.
    const submitted = submitJob(dir, { type: "text_analysis",
      text: `Signal ${event.kind}; magnitude ${event.magnitude}; sequence ${event.seq}` }, record.key);
    withExclusive(dir, () => {
      assertRunning(dir, "acknowledge-event-delivery");
      const state = load(dir);
      if (record.sequence <= (state.checkpoint ?? 0)) return;
      const current = state.records[record.sequence - (state.checkpoint ?? 0) - 1];
      if (current.state === "acknowledged") return;
      current.state = "acknowledged";
      current.jobId = submitted.job.id;
      save(dir, state);
      acknowledged++;
    });
  }
  return { acknowledged, ...deliveryStatus(dir) };
}

// Archive only a contiguous acknowledged prefix. Journal events are never
// deleted: this checkpoint bounds delivery state, not organism history.
export function archiveDeliveries(dir, acknowledgement) {
  if (acknowledgement !== "ARCHIVE_EVENT_DELIVERIES") throw Error("Explicit ARCHIVE_EVENT_DELIVERIES required");
  return withExclusive(dir, () => {
    assertRunning(dir, "archive-event-deliveries");
    const state = load(dir);
    const archives = state.archives ?? [];
    if (archives.length >= 16) throw Error("Event archive capacity reached");
    const end = state.records.findIndex(record => record.state !== "acknowledged");
    const count = end < 0 ? state.records.length : end;
    if (!count) return { archived: 0, checkpoint: state.checkpoint ?? 0 };
    const journal = readJournal(dir);
    const records = state.records.slice(0, count).map(record =>
      ({ ...record, eventHash: hash(journal[record.sequence - 1]) }));
    const body = { number: archives.length + 1, previous: state.archiveHead ?? ZERO,
      start: (state.checkpoint ?? 0) + 1, end: records.at(-1).sequence, records };
    const archive = { ...body, digest: hash(body) };
    save(dir, { ...state, checkpoint: body.end, archives: [...archives, archive],
      archiveHead: archive.digest, records: state.records.slice(count) });
    return { archived: count, checkpoint: body.end, digest: archive.digest };
  });
}

export function inspectDeliveryArchives(dir) {
  const state = load(dir);
  return { verified: true, checkpoint: state.checkpoint ?? 0,
    archives: (state.archives ?? []).map(({ number, start, end, digest }) => ({ number, start, end, digest })) };
}
