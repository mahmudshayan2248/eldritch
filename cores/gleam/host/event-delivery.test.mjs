import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { captureEvents, deliverEvents, deliveryStatus } from "./event-delivery.mjs";
import { listJobs } from "./mesh-state.mjs";
import { changeInterlock } from "./resilience-state.mjs";

test("journal outbox replay acknowledges exact idempotent mesh submissions", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-delivery-"));
  const copy = mkdtempSync(join(tmpdir(), "eldritch-delivery-copy-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(copy, { recursive: true, force: true }); });
  birth(dir);
  recordSignal("discovery", 2, { directory: dir });
  assert.equal(captureEvents(dir).captured, 1);
  assert.equal(deliverEvents(dir).acknowledged, 1);
  const file = join(dir, "event-outbox.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  // Simulate persisted submission with acknowledgement write interrupted.
  state.records[0].state = "pending";
  state.records[0].jobId = null;
  writeFileSync(file, JSON.stringify(state));
  assert.equal(deliverEvents(dir).acknowledged, 1);
  assert.equal(listJobs(dir).length, 1);
  assert.equal(deliveryStatus(dir).acknowledged, 1);
  backup(copy, dir);
  assert.deepEqual(deliveryStatus(copy), deliveryStatus(dir));
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => deliverEvents(dir), /emergency/);
});
