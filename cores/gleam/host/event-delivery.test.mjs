import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import { captureEvents, deliverEvents, deliveryStatus, archiveDeliveries, inspectDeliveryArchives } from "./event-delivery.mjs";
import { appendJournal } from "./store.mjs";

test("delivery checkpoints preserve replay and reject historical content corruption", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-event-retention-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  recordSignal("discovery", 1, { directory: dir });
  captureEvents(dir);
  assert.equal(archiveDeliveries(dir, "ARCHIVE_EVENT_DELIVERIES").archived, 0);
  deliverEvents(dir);
  assert.equal(archiveDeliveries(dir, "ARCHIVE_EVENT_DELIVERIES").checkpoint, 1);
  recordSignal("discovery", 2, { directory: dir });
  assert.equal(deliverEvents(dir).acknowledged, 1);
  assert.equal(listJobs(dir).length, 2);
  assert.equal(inspectDeliveryArchives(dir).verified, true);
  const file = join(dir, "event-outbox.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.archives[0].records[0].eventHash = "0".repeat(64);
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => deliveryStatus(dir), /integrity/);
});

test("capture applies backpressure without losing uncaptured journal events", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-event-pressure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  for (let seq = 1; seq <= 300; seq++) appendJournal(dir,
    { seq, id: `fixture-${seq}`, kind: "discovery", magnitude: 1, at: 1, key: null });
  assert.equal(captureEvents(dir).captured, 256);
  assert.equal(captureEvents(dir).captured, 0);
  assert.equal(deliveryStatus(dir).backlog, 44);
  assert.equal(archiveDeliveries(dir, "ARCHIVE_EVENT_DELIVERIES").archived, 0);
});

for (const phase of ["partial", "before", "after"]) {
  test(`event archive SIGKILL ${phase} persistence preserves checkpoint continuity`, t => {
    const dir = mkdtempSync(join(tmpdir(), "eldritch-event-archive-crash-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    birth(dir); recordSignal("discovery", 1, { directory: dir }); deliverEvents(dir);
    const before = readFileSync(join(dir, "event-outbox.json"), "utf8");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const write = fs.writeFileSync;
      fs.writeFileSync = (target, data, options) => {
        if ('${phase}' === 'partial' && typeof target === 'string' && target.includes('/event-outbox.json.')) {
          write(target, data.slice(0, Math.floor(data.length / 2)), options);
          process.kill(process.pid, 'SIGKILL');
        }
        return write(target, data, options);
      };
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to.endsWith('/event-outbox.json') && '${phase}' === 'before') process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (to.endsWith('/event-outbox.json')) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { archiveDeliveries } = await import('./event-delivery.mjs');
      archiveDeliveries(process.env.TEST_DATA, 'ARCHIVE_EVENT_DELIVERIES');
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, timeout: 10000 });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.equal(inspectDeliveryArchives(dir).checkpoint, phase === "after" ? 1 : 0);
    if (phase !== "after") assert.equal(readFileSync(join(dir, "event-outbox.json"), "utf8"), before);
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), old, old);
    archiveDeliveries(dir, "ARCHIVE_EVENT_DELIVERIES");
    recordSignal("discovery", 2, { directory: dir });
    deliverEvents(dir);
    assert.equal(deliveryStatus(dir).cursor, 2);
    assert.equal(listJobs(dir).length, 2);
  });
}
import { listJobs } from "./mesh-state.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { doctor } from "./resilience-doctor.mjs";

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
  assert.equal(doctor(dir).checks.find(row => row.name === "event-delivery").ok, true);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, 'null');
  assert.equal(doctor(dir).checks.find(row => row.name === "event-delivery").ok, false);
  writeFileSync(file, original);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => deliverEvents(dir), /emergency/);
});

for (const phase of ['before', 'after']) {
  test(`event acknowledgement SIGKILL ${phase} rename replays without duplicate delivery`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'eldritch-event-crash-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    birth(dir);
    recordSignal('discovery', 1, { directory: dir });
    const killed = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      let writes = 0;
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        const ack = to.endsWith('/event-outbox.json') && ++writes === 2;
        if (ack && '${phase}' === 'before') process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (ack) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { deliverEvents } = await import('./event-delivery.mjs');
      deliverEvents(process.env.TEST_DATA);
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, timeout: 10000 });
    assert.equal(killed.signal, 'SIGKILL');
    assert.equal(listJobs(dir).length, 1);
    // The process is confirmed dead. Age only this fixture lock so production
    // stale-owner recovery can run without a 30-second wall-clock test delay.
    const old = new Date(Date.now() - 31000);
    utimesSync(join(dir, 'runtime.lock'), old, old);
    deliverEvents(dir);
    assert.equal(listJobs(dir).length, 1);
    assert.equal(deliveryStatus(dir).acknowledged, 1);
  });
}
