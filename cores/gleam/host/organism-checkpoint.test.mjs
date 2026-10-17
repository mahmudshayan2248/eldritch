import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, readFileSync, writeFileSync,
  unlinkSync, symlinkSync, utimesSync, existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { birth, recordSignal, replay, status, backup } from "./runtime.mjs";
import { readJournal, readIdentity } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { archiveJournal, inspectJournalCheckpoints } from "./journal-checkpoints.mjs";
import {
  hydrateReplay, createOrganismCheckpoint, inspectOrganismCheckpoint,
} from "./organism-checkpoint.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { restoreDrill } from "./restore-drill.mjs";

const TOKEN = "CREATE_TYPED_ORGANISM_CHECKPOINT";
const J_TOKEN = "ARCHIVE_ELDRITCH_JOURNAL";
const hash = value => createHash("sha256").update(value).digest("hex");
function fixture(t, count = 6) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-hydration-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  birth(dir);
  for (let i = 0; i < count; i++) {
    recordSignal(i % 3 === 0 ? "discovery" : "heartbeat", 1,
      { directory: dir, key: "hydration:" + i });
  }
  return dir;
}
const pause = dir => changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
const resume = dir => changeInterlock(dir, "running", "RESUME_ELDRITCH");

test("legacy replay remains unchanged and checkpoint creation requires explicit pause", t => {
  const dir = fixture(t, 6);
  const events = readJournal(dir);
  assert.equal(inspectOrganismCheckpoint(dir).present, false);
  assert.equal(hydrateReplay(dir, events).mode, "full-replay");
  const original = replay(dir);
  const projection = status(dir);
  assert.throws(() => createOrganismCheckpoint(dir, "WRONG"), /Explicit/);
  assert.throws(() => createOrganismCheckpoint(dir, TOKEN), /Pause/);
  pause(dir);
  assert.equal(createOrganismCheckpoint(dir, TOKEN).sequence, 6);
  const result = inspectOrganismCheckpoint(dir, { verifyFullReplay: true });
  assert.equal(result.present, true);
  assert.equal(result.fullReplayEquivalent, true);
  assert.equal(result.sequence, 6);
  assert.equal(result.replayedEvents, 0);
  assert.equal(hydrateReplay(dir, events).mode, "typed-checkpoint");
  assert.equal(hydrateReplay(dir, events).replayedEvents, 0);
  assert.deepEqual(replay(dir), original);
  assert.deepEqual(status(dir), projection);
});

test("new events replay only the suffix and retain the exact canonical state", t => {
  const dir = fixture(t, 4);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  resume(dir);
  recordSignal("alarm", 90, { directory: dir, key: "hydration:alarm" });
  recordSignal("recover", 50, { directory: dir, key: "hydration:recover" });
  recordSignal("discovery", 2, { directory: dir, key: "hydration:quarantine-ignore" });
  const events = readJournal(dir);
  const accelerated = hydrateReplay(dir, events);
  const original = hydrateReplay(dir, events, { fullReplay: true });
  assert.equal(accelerated.checkpointSequence, 4);
  assert.equal(accelerated.replayedEvents, 3);
  assert.equal(original.replayedEvents, 7);
  assert.equal(accelerated.state.identity, original.state.identity);
  assert.deepEqual(accelerated.state, original.state);
  assert.equal(inspectOrganismCheckpoint(dir, { verifyFullReplay: true }).fullReplayEquivalent, true);
});

test("archive migration after checkpoint keeps provenance-bound state unchanged", t => {
  const dir = fixture(t, 7);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  const original = readJournal(dir);
  const previous = replay(dir);
  assert.equal(archiveJournal(dir, J_TOKEN, 4).archived, 4);
  assert.equal(archiveJournal(dir, J_TOKEN, 2).archived, 2);
  assert.deepEqual(readJournal(dir), original);
  assert.deepEqual(replay(dir), previous);
  assert.equal(inspectOrganismCheckpoint(dir, { verifyFullReplay: true }).fullReplayEquivalent, true);
  assert.equal(inspectJournalCheckpoints(dir).typedReplayEquivalent, true);
  const result = createOrganismCheckpoint(dir, TOKEN);
  assert.equal(result.fullReplayEquivalent, true);
});

test("verified snapshot and offline restored replica preserve typed hydration", t => {
  const dir = fixture(t, 5);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  archiveJournal(dir, J_TOKEN, 3);
  const snapshot = mkdtempSync(join(tmpdir(), "eldritch-hydration-backup-"));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  backup(snapshot, dir);
  assert.equal(verifySnapshot(snapshot).valid, true);
  assert.equal(inspectOrganismCheckpoint(snapshot, { verifyFullReplay: true }).fullReplayEquivalent, true);
  assert.equal(restoreDrill(snapshot, { liveDirectory: dir }).passed, true);
  assert.deepEqual(readJournal(snapshot), readJournal(dir));
  assert.deepEqual(hydrateReplay(snapshot).state, hydrateReplay(dir).state);
});

test("tampering and forged checksum cannot create an unverified organism state", t => {
  const dir = fixture(t, 5);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  const file = join(dir, "organism-checkpoint.json");
  const original = readFileSync(file, "utf8");
  const data = JSON.parse(original);
  data.state.energy = 1;
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => hydrateReplay(dir), /checkpoint integrity/);
  assert.throws(() => createOrganismCheckpoint(dir, TOKEN), /checkpoint integrity/);
  const { digest: _, ...body } = data;
  data.digest = hash(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => hydrateReplay(dir), /checkpoint proof mismatch/);
  assert.throws(() => verifySnapshot(dir), /integrity manifest is missing/);
  writeFileSync(file, original);
  const history = JSON.parse(readFileSync(file, "utf8"));
  history.identity = "eldritch-impostor";
  const { digest: seal, ...rest } = history;
  history.digest = hash(JSON.stringify(rest));
  writeFileSync(file, JSON.stringify(history));
  assert.throws(() => inspectOrganismCheckpoint(dir), /identity mismatch/);
  writeFileSync(file, original);
  assert.equal(inspectOrganismCheckpoint(dir).verified, true);
});

test("safety interlock and missing checkpoint behavior remain explicit", t => {
  const dir = fixture(t, 3);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  const file = join(dir, "organism-checkpoint.json");
  const data = readFileSync(file, "utf8");
  unlinkSync(file);
  assert.equal(inspectOrganismCheckpoint(dir).present, false);
  assert.equal(hydrateReplay(dir).mode, "full-replay");
  symlinkSync(join(dir, "dangling-path"), file);
  assert.throws(() => hydrateReplay(dir), /bounded regular file/);
  unlinkSync(file);
  writeFileSync(file, data);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => createOrganismCheckpoint(dir, TOKEN), /Pause|emergency|work/);
  // Inspection remains permissible even when the emergency interlock is set.
  assert.equal(inspectOrganismCheckpoint(dir, { verifyFullReplay: true }).verified, true);
});

for (const when of ["before", "after"]) {
  test("SIGKILL " + when + " typed checkpoint atomic rename preserves restart state", t => {
    const dir = fixture(t, 4);
    pause(dir);
    const expected = hydrateReplay(dir, undefined, { fullReplay: true }).state;
    const source = [
      'import fs from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'const previous = fs.renameSync;',
      'fs.renameSync = (from, to) => {',
      '  if (to.endsWith("/organism-checkpoint.json") && process.env.KILL_WHEN === "before") process.kill(process.pid, "SIGKILL");',
      '  previous(from, to);',
      '  if (to.endsWith("/organism-checkpoint.json")) process.kill(process.pid, "SIGKILL");',
      '};',
      'syncBuiltinESMExports();',
      'const { createOrganismCheckpoint } = await import("./organism-checkpoint.mjs");',
      'createOrganismCheckpoint(process.env.TEST_DATA, "CREATE_TYPED_ORGANISM_CHECKPOINT");',
    ].join("\n");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, KILL_WHEN: when, TEST_DATA: dir },
      timeout: 10000,
    });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    const previousLock = new Date(Date.now() - 31000);
    utimesSync(join(dir, "runtime.lock"), previousLock, previousLock);
    assert.deepEqual(hydrateReplay(dir).state, expected);
    assert.equal(inspectOrganismCheckpoint(dir).present, when === "after");
    const renewed = createOrganismCheckpoint(dir, TOKEN);
    assert.equal(renewed.fullReplayEquivalent, true);
    assert.deepEqual(hydrateReplay(dir).state, expected);
  });
}

test("checkpoint inspection CLI does not initialize missing organism data", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-checkpoint-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const absent = join(dir, "missing");
  for (const command of ["status", "verify"]) {
    const run = spawnSync(process.execPath, ["host/cli.mjs", "checkpoint", command], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ELDRITCH_NATIVE_DATA: absent }, timeout: 10000,
    });
    assert.equal(run.status, 2, run.stderr.toString());
    assert.equal(existsSync(absent), false);
  }
});

test("semantic version mismatch refuses even a valid self-consistent checksum", t => {
  const dir = fixture(t, 3);
  pause(dir);
  createOrganismCheckpoint(dir, TOKEN);
  const file = join(dir, "organism-checkpoint.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(data.stateVersion, 1);
  data.stateVersion = 2;
  const { digest: previousDigest, ...body } = data;
  data.digest = hash(JSON.stringify(body));
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => hydrateReplay(dir), /schema or identity mismatch/);
  assert.throws(() => inspectOrganismCheckpoint(dir), /schema or identity mismatch/);
});
