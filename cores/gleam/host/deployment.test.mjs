import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, recordSignal, backup } from "./runtime.mjs";
import {
  preparePersistence, verifyPersistence, persistenceStatus,
} from "./deployment-persistence.mjs";
import {
  createReleaseManifest, verifyRelease,
} from "./release-manifest.mjs";
import { restoreDrill } from "./restore-drill.mjs";
import { provisionWorker, submitJob } from "./mesh-state.mjs";
import { engageInterlock } from "./resilience-actions.mjs";
import { hostingPreflight } from "./resilience-doctor.mjs";
import { runTopologyDrill } from "../scripts/validate-topology.mjs";
import { runNetworkFailureDrill } from "../scripts/validate-network-failures.mjs";

const T = 1_790_000_000_000;

function directory(t, prefix = "eldritch-deploy-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function packageFixture(t) {
  const root = directory(t, "eldritch-release-");
  mkdirSync(join(root, "host"), { recursive: true });
  mkdirSync(join(root, "build", "dev", "javascript", "eldritch_native"), {
    recursive: true,
  });
  writeFileSync(join(root, "package.json"), '{"name":"eldritch","version":"0.8.0"}');
  writeFileSync(join(root, "host", "cli.mjs"), "export function serve() { return 1; }\n");
  writeFileSync(join(root, "host", "worker.mjs"), "export function worker() { return 1; }\n");
  writeFileSync(join(root, "build", "dev", "javascript",
    "eldritch_native", "eldritch_native.mjs"), "export const valid = true;\n");
  return root;
}

test("prepare/verify proves continuity only across distinct process IDs", t => {
  const dir = directory(t);
  const id = birth(dir).id;
  recordSignal("discovery", 1, { directory: dir });
  const ready = preparePersistence(dir, { now: T, pid: 222 });
  assert.equal(ready.identity, id);
  assert.equal(ready.journalLength, 1);
  assert.equal(persistenceStatus(dir, T).verified, false);
  assert.throws(() => verifyPersistence(dir, {
    now: T + 1000, pid: 222,
  }), /distinct process/);
  assert.throws(() => preparePersistence(dir, { now: T + 1000, pid: 333 }),
    /unverified challenge/);
  recordSignal("heartbeat", 1, { directory: dir });
  const verified = verifyPersistence(dir, { now: T + 1500, pid: 333 });
  assert.equal(verified.verified, true);
  assert.equal(verified.crossProcess, true);
  assert.equal(verified.identity, id);
  assert.equal(persistenceStatus(dir, T + 2000).verified, true);
  assert.equal(persistenceStatus(dir, T + 49 * 60 * 60 * 1000).verified, false);
  assert.equal(persistenceStatus(dir, T + 49 * 60 * 60 * 1000).status, "expired");
  assert.equal(birth(dir).id, id);
});

test("persistence marker refuses tampering, expired challenge and journal truncation", t => {
  const dir = directory(t);
  birth(dir);
  recordSignal("heartbeat", 1, { directory: dir });
  preparePersistence(dir, { now: T, pid: 12 });
  const path = join(dir, "deployment-persistence-proof.json");
  const value = JSON.parse(readFileSync(path, "utf8"));
  const copy = JSON.stringify(value);
  value.journalLength = 0;
  writeFileSync(path, JSON.stringify(value));
  assert.throws(() => verifyPersistence(dir, { now: T + 1, pid: 13 }),
    /integrity/);
  writeFileSync(path, copy);
  assert.throws(() => verifyPersistence(dir, {
    now: T + 49 * 60 * 60 * 1000, pid: 13,
  }), /expired/);
  assert.equal(persistenceStatus(dir, T + 50 * 60 * 60 * 1000).status, "expired");
});

test("release manifest detects changed, added and symlinked release files", t => {
  const root = packageFixture(t);
  const report = createReleaseManifest(root, { sourceCommit: "test-release-commit" });
  assert.ok(report.contentHash.length === 64);
  assert.equal(verifyRelease(root).valid, true);
  assert.equal(verifyRelease(root).sourceCommit, "test-release-commit");
  assert.throws(() => createReleaseManifest(root), /already exists/);
  writeFileSync(join(root, "host", "cli.mjs"), "CORRUPTED");
  assert.throws(() => verifyRelease(root), /checksum|mismatch/);
  writeFileSync(join(root, "host", "cli.mjs"),
    "export function serve() { return 1; }\n");
  assert.equal(verifyRelease(root).valid, true);
  writeFileSync(join(root, "unexpected-file.mjs"), "malicious-extra");
  assert.throws(() => verifyRelease(root), /checksum|unexpected/);
  rmSync(join(root, "unexpected-file.mjs"));
  symlinkSync(join(root, "host", "cli.mjs"), join(root, "host", "symlink.mjs"));
  assert.throws(() => verifyRelease(root), /symlinks/);
});

test("preflight fails despite operator attestations if proof or release is missing", t => {
  const dir = directory(t);
  birth(dir);
  const root = packageFixture(t);
  createReleaseManifest(root);
  const settings = {
    ELDRITCH_NATIVE_DATA: dir,
    ELDRITCH_RELEASE_ROOT: root,
    ELDRITCH_NATIVE_TOKEN: "a".repeat(64),
    ELDRITCH_NATIVE_WEB_MODE: "1",
    ELDRITCH_NATIVE_HOST: "0.0.0.0",
    ELDRITCH_HOSTING_PERSISTENCE_VERIFIED: "1",
    ELDRITCH_HOSTING_TLS_VERIFIED: "1",
    ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED: "1",
    ELDRITCH_HOSTING_CRON_VERIFIED: "1",
  };
  assert.equal(hostingPreflight(dir, settings, { runningReleaseRoot: root }).passed, false);
  preparePersistence(dir, { now: Date.now(), pid: 1200 });
  verifyPersistence(dir, { now: Date.now(), pid: 1201 });
  assert.equal(hostingPreflight(dir, settings, { runningReleaseRoot: root }).passed, true);
  assert.equal(hostingPreflight(dir, settings).passed, false,
    "A valid manifest from a different code directory must not certify the running app");
  assert.equal(hostingPreflight(dir, {
    ...settings, ELDRITCH_RELEASE_ROOT: "/tmp/not-a-release",
  }, { runningReleaseRoot: root }).passed, false);
  assert.equal(hostingPreflight(dir, settings).actualRemoteDeploymentVerified, false);
});

test("isolated restore rehearsal verifies safety mode, history and durable queue", t => {
  const dir = directory(t);
  const target = directory(t, "eldritch-backup-rehearsal-");
  birth(dir);
  recordSignal("discovery", 1, { directory: dir });
  provisionWorker(dir, "mac-mini");
  submitJob(dir, { type: "numeric_profile", samples: [1, 5, 9] }, "backup-task");
  engageInterlock(dir, "paused", "PAUSE_ELDRITCH");
  const report = backup(target, dir);
  const restored = restoreDrill(target, { liveDirectory: dir });
  assert.equal(restored.passed, true);
  assert.equal(restored.identityPreserved, true);
  assert.equal(restored.eventCountPreserved, true);
  assert.equal(restored.resilienceModePreserved, "paused");
  assert.equal(restored.workerQueue.pending, 1);
  assert.equal(restored.snapshotHash, report.integrity.rootHash);
  assert.equal(restored.activeDirectoryUnchanged, true);
  assert.throws(() => restoreDrill(dir, { liveDirectory: dir }), /active data/);
  assert.throws(() => restoreDrill(target, { liveDirectory: target }), /active data/);
});

test("separate OS processes survive coordinator restart and finish authenticated work", async () => {
  const report = await runTopologyDrill();
  assert.equal(report.passed, true);
  assert.equal(report.coordinatorRestarted, true);
  assert.equal(report.independentWorkerProcess, true);
  assert.equal(report.identityPreserved, true);
  assert.equal(report.verifiedResult, true);
  assert.equal(report.realHostingerValidated, false);
  assert.equal(report.physicalMacMiniValidated, false);
});

test("separate processes recover leases across injected network failures", async () => {
  const report = await runNetworkFailureDrill();
  assert.equal(report.passed, true);
  assert.equal(report.claimResponseLost, true);
  assert.equal(report.originalLeaseRecovered, true);
  assert.equal(report.expiredLeaseReassigned, true);
  assert.equal(report.staleCompletionRejected, true);
  assert.equal(report.coordinatorRestartRecovered, true);
  assert.equal(report.deadLetterAfterAttempts, 3);
  assert.equal(report.identityPreserved, true);
  assert.equal(report.realHostingerValidated, false);
  assert.equal(report.physicalMacMiniValidated, false);
});
