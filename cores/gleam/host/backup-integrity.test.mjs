import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth, backup, recordSignal } from "./runtime.mjs";
import { provisionWorker, submitJob } from "./mesh-state.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";

function dir(t) {
  const location = mkdtempSync(join(tmpdir(), "eldritch-snapshot-"));
  t.after(() => rmSync(location, { force: true, recursive: true }));
  return location;
}

test("snapshot integrity verifies complete replay and queue without restoring over live files", t => {
  const source = dir(t);
  const destination = dir(t);
  birth(source);
  recordSignal("heartbeat", 1, { directory: source, key: "backup-test" });
  provisionWorker(source, "backup-node");
  submitJob(source, {
    type: "numeric_profile", samples: [5, 6, 7],
  }, "snapshot:numbers");
  const backed = backup(destination, source);
  assert.ok(existsSync(join(destination, "manifest.json")));
  assert.ok(backed.integrity.verifiedFiles >= 4);
  const checked = verifySnapshot(destination);
  assert.equal(checked.valid, true);
  assert.equal(checked.events, 1);
  assert.equal(checked.identity, birth(source).id);
  assert.equal(checked.rootHash, backed.integrity.rootHash);
});

test("single-bit corruption in copied JSON is detected before any restore", t => {
  const source = dir(t);
  const destination = dir(t);
  birth(source);
  backup(destination, source);
  const identity = join(destination, "identity.json");
  const contents = readFileSync(identity, "utf8");
  writeFileSync(identity, contents.replace("eldritch-", "mismatch-"));
  assert.throws(() => verifySnapshot(destination), /SHA-256|changed|integrity/i);
});

test("forged or missing manifest is detected", t => {
  const source = dir(t);
  const destination = dir(t);
  birth(source);
  backup(destination, source);
  const file = join(destination, "manifest.json");
  const contents = JSON.parse(readFileSync(file, "utf8"));
  contents.rootHash = "0".repeat(64);
  writeFileSync(file, JSON.stringify(contents));
  assert.throws(() => verifySnapshot(destination), /integrity/i);
  rmSync(file);
  assert.throws(() => verifySnapshot(destination), /missing/i);
});
