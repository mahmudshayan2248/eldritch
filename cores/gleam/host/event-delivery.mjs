// Journal-backed, bounded local event outbox. Delivery is at least once;
// mesh idempotency keys make replay safe across the submit/ack crash window.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJournal, readIdentity, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import { assertRunning } from "./resilience-state.mjs";
import { submitJob } from "./mesh-state.mjs";

const path = dir => join(dir, "event-outbox.json");
const MAX_RECORDS = 256;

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
      state.records.length !== state.cursor) throw Error("Invalid event outbox");
  const journal = readJournal(dir);
  for (const [index, record] of state.records.entries()) {
    const event = journal[index];
    if (!event || record.sequence !== index + 1 || record.eventId !== event.id ||
        record.key !== `event:${identity.id}:${event.id}` ||
        !["pending", "acknowledged"].includes(record.state) ||
        (record.state === "acknowledged" && typeof record.jobId !== "string")) {
      throw Error("Event outbox replay integrity mismatch");
    }
  }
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
    if (journal.length > MAX_RECORDS) throw Error("Event outbox capacity reached; archival required");
    for (const event of journal.slice(state.cursor)) {
      state.records.push({ sequence: event.seq, eventId: event.id,
        key: `event:${state.identity}:${event.id}`, state: "pending", jobId: null });
    }
    const captured = journal.length - state.cursor;
    state.cursor = journal.length;
    save(dir, state);
    return { captured, pending: state.records.filter(row => row.state === "pending").length };
  });
}

export function deliveryStatus(dir) {
  const state = load(dir);
  return { cursor: state.cursor, capacity: MAX_RECORDS,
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
      const current = state.records[record.sequence - 1];
      if (current.state === "acknowledged") return;
      current.state = "acknowledged";
      current.jobId = submitted.job.id;
      save(dir, state);
      acknowledged++;
    });
  }
  return { acknowledged, ...deliveryStatus(dir) };
}
