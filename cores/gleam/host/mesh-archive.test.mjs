import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth, backup } from "./runtime.mjs";
import { provisionWorker, submitJob, archiveMeshAudit, meshStatus, inspectMeshArchives } from "./mesh-state.mjs";
import { engageInterlock, resumeInterlock } from "./resilience-actions.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

test("mesh audit capacity is recoverable and archive capacity fails without writes", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-archive-capacity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  provisionWorker(dir, "worker-one");
  engageInterlock(dir, "paused", "PAUSE_ELDRITCH");
  const file = join(dir, "mesh-state.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.audit = [];
  let previous = "0".repeat(64);
  for (let number = 1; number <= 2048; number++) {
    const body = { number, at: number, action: "fixture", details: {}, previous };
    const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    state.audit.push({ ...body, hash });
    previous = hash;
  }
  writeFileSync(file, JSON.stringify(state));
  assert.equal(archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT").archived, 2048);
  for (let index = 1; index < 16; index++) archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT");
  const before = readFileSync(file, "utf8");
  assert.throws(() => archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT"), /capacity/);
  assert.equal(readFileSync(file, "utf8"), before);
});

for (const phase of ["before", "after"]) {
  test(`SIGKILL ${phase} archival rename leaves a complete readable generation`, t => {
    const dir = mkdtempSync(join(tmpdir(), "eldritch-archive-crash-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    birth(dir);
    provisionWorker(dir, "worker-one");
    engageInterlock(dir, "paused", "PAUSE_ELDRITCH");
    const file = join(dir, "mesh-state.json");
    const before = readFileSync(file, "utf8");
    // Instrument only the child process's filesystem binding; production has
    // no crash switches. Kill at the real atomic rename boundary.
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to.endsWith('/mesh-state.json') && process.env.CRASH_PHASE === 'before')
          process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (to.endsWith('/mesh-state.json') && process.env.CRASH_PHASE === 'after')
          process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { archiveMeshAudit } = await import('./mesh-state.mjs');
      archiveMeshAudit(process.env.TEST_DATA, 'ARCHIVE_MESH_AUDIT');
    `], { cwd: new URL('.', import.meta.url),
      env: { ...process.env, TEST_DATA: dir, CRASH_PHASE: phase }, timeout: 10000 });
    assert.equal(child.signal, "SIGKILL");
    assert.equal(meshStatus(dir).workersTotal, 1);
    const after = JSON.parse(readFileSync(file, "utf8"));
    if (phase === "before") assert.equal(readFileSync(file, "utf8"), before);
    else assert.equal(after.auditArchives.length, 1);
  });
}

test("paused mesh archival retains integrity and idempotency through backup recovery", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-archive-"));
  const snapshot = mkdtempSync(join(tmpdir(), "eldritch-archive-backup-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(snapshot, { recursive: true, force: true }); });
  birth(dir);
  provisionWorker(dir, "worker-one");
  const spec = { type: "text_analysis", text: "retained idempotency" };
  const original = submitJob(dir, spec, "archive:key");
  assert.throws(() => archiveMeshAudit(dir, "wrong"), /Explicit/);
  assert.throws(() => archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT"), /Pause/);
  engageInterlock(dir, "paused", "PAUSE_ELDRITCH");
  const report = archiveMeshAudit(dir, "ARCHIVE_MESH_AUDIT");
  assert.ok(report.archived >= 2);
  assert.equal(meshStatus(dir).auditEntries, 1);
  const unchanged = readFileSync(join(dir, "mesh-state.json"), "utf8");
  assert.equal(inspectMeshArchives(dir).archives.length, 1);
  assert.equal(inspectMeshArchives(dir, 1, 1).entries.length, 1);
  assert.throws(() => inspectMeshArchives(dir, 2), /not found/);
  assert.throws(() => inspectMeshArchives(dir, 1, 201), /limit/);
  assert.equal(readFileSync(join(dir, "mesh-state.json"), "utf8"), unchanged);
  backup(snapshot, dir);
  assert.equal(verifySnapshot(snapshot).valid, true);
  assert.equal(meshStatus(snapshot).counts.pending, 1);
  resumeInterlock(dir, "RESUME_ELDRITCH");
  const repeated = submitJob(dir, spec, "archive:key");
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.job.id, original.job.id);
  const file = join(dir, "mesh-state.json");
  const saved = readFileSync(file, "utf8");
  const damaged = JSON.parse(saved);
  damaged.auditArchives[0].entries[0].action = "forged";
  writeFileSync(file, JSON.stringify(damaged));
  assert.throws(() => meshStatus(dir), /archive integrity/);
  const missing = JSON.parse(saved);
  missing.auditArchives = [];
  writeFileSync(file, JSON.stringify(missing));
  assert.throws(() => meshStatus(dir), /anchor mismatch/);
  writeFileSync(file, saved);
  assert.equal(meshStatus(dir).counts.pending, 1);
});
