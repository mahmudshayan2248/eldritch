import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { birth, backup } from "./runtime.mjs";
import { changeInterlock, archiveResilienceAudit, interlockStatus, resilienceArchives, assertRunning } from "./resilience-state.mjs";
import { resumeInterlock } from "./resilience-actions.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { spawnSync } from "node:child_process";

for (const phase of ["partial", "before", "after"]) {
  test(`resilience archive SIGKILL ${phase} rename preserves emergency stop`, t => {
    const dir = mkdtempSync(join(tmpdir(), "eldritch-interlock-crash-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    birth(dir);
    changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
    const file = join(dir, "resilience-state.json");
    const before = readFileSync(file, "utf8");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const write = fs.writeFileSync;
      fs.writeFileSync = (target, data, options) => {
        if ('${phase}' === 'partial' && typeof target === 'string' && target.includes('/resilience-state.json.')) {
          write(target, data.slice(0, Math.floor(data.length / 2)), options);
          process.kill(process.pid, 'SIGKILL');
        }
        return write(target, data, options);
      };
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to.endsWith('/resilience-state.json') && '${phase}' === 'before')
          process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (to.endsWith('/resilience-state.json')) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      const { archiveResilienceAudit } = await import('./resilience-state.mjs');
      archiveResilienceAudit(process.env.TEST_DATA, 'ARCHIVE_RESILIENCE_AUDIT');
    `], { cwd: new URL('.', import.meta.url), env: { ...process.env, TEST_DATA: dir }, timeout: 10000 });
    assert.equal(child.signal, "SIGKILL", child.stderr?.toString());
    assert.equal(interlockStatus(dir).mode, "emergency");
    assert.equal(interlockStatus(dir).revision, 1);
    assert.throws(() => assertRunning(dir), /emergency/);
    assert.equal(resilienceArchives(dir).archives.length, phase === "after" ? 1 : 0);
    if (phase !== "after") assert.equal(readFileSync(file, "utf8"), before);
  });
}

test("resilience archive capacity rejects writes without losing stopped history", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-interlock-capacity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  for (let i = 0; i < 16; i++) {
    changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
    archiveResilienceAudit(dir, "ARCHIVE_RESILIENCE_AUDIT");
    if (i < 15) changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  }
  const file = join(dir, "resilience-state.json");
  const before = readFileSync(file, "utf8");
  assert.throws(() => archiveResilienceAudit(dir, "ARCHIVE_RESILIENCE_AUDIT"), /capacity/);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(resilienceArchives(dir).archives.length, 16);
  assert.throws(() => assertRunning(dir), /emergency/);
});

test("resilience archival preserves stopped mode and monotonic revisions through recovery", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-safety-archive-"));
  const copy = mkdtempSync(join(tmpdir(), "eldritch-safety-copy-"));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(copy, { recursive: true, force: true }); });
  birth(dir);
  assert.throws(() => archiveResilienceAudit(dir, "ARCHIVE_RESILIENCE_AUDIT"), /Stop/);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => archiveResilienceAudit(dir, "wrong"), /Explicit/);
  const archived = archiveResilienceAudit(dir, "ARCHIVE_RESILIENCE_AUDIT");
  assert.equal(archived.revision, 1);
  assert.equal(interlockStatus(dir).mode, "emergency");
  assert.throws(() => assertRunning(dir), /emergency/);
  backup(copy, dir);
  assert.equal(verifySnapshot(copy).valid, true);
  assert.equal(interlockStatus(copy).mode, "emergency");
  resumeInterlock(dir, "RESUME_ELDRITCH");
  assert.equal(interlockStatus(dir).revision, 2);
  changeInterlock(dir, "emergency", "EMERGENCY_STOP_ELDRITCH");
  archiveResilienceAudit(dir, "ARCHIVE_RESILIENCE_AUDIT");
  assert.equal(resilienceArchives(dir).archives.length, 2);
  assert.equal(interlockStatus(dir).revision, 3);
  const file = join(dir, "resilience-state.json");
  const saved = readFileSync(file, "utf8");
  const damaged = JSON.parse(saved);
  damaged.auditArchives[0].mode = "running";
  writeFileSync(file, JSON.stringify(damaged));
  assert.throws(() => assertRunning(dir), /archive/);
  assert.throws(() => resumeInterlock(dir, "RESUME_ELDRITCH"), /archive/);
  writeFileSync(file, saved);
  assert.equal(interlockStatus(dir).mode, "emergency");
});
