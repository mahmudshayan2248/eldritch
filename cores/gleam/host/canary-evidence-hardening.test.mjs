import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, readFileSync, writeFileSync,
  rmSync, symlinkSync, existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  recordCanaryEvidence, verifyCanaryEvidence,
} from "./canary-evidence.mjs";

// Pure synthetic data: no network traffic, no administrator credentials,
// no ELDRITCH_NATIVE_DATA writes, and no actual production attestations.
const NAMES = [
  "public-health", "anonymous-admin-rejected",
  "authenticated-admin-status", "authenticated-readiness",
  "durable-identity", "read-only-mesh",
  "worker-auth-check", "worker-not-admin",
];
const acceptedStatus = name =>
  ["anonymous-admin-rejected", "worker-not-admin"].includes(name) ? 401 : 200;

function report({ worker = true, failed = null } = {}) {
  const names = worker ? NAMES : NAMES.slice(0, 6);
  return {
    schema: 1, phase: 9, targetHost: "eldritch.example.org",
    measuredAt: 1_700_000_000_000,
    remoteRequests: names.length, remoteMutations: 0,
    workerAuthorizationTested: worker,
    mockedTransport: true, transport: "https",
    checks: names.map(name => ({
      name, httpStatus: name === failed ? 503 : acceptedStatus(name),
      elapsedMs: 2, passed: name !== failed,
    })),
    passed: worker && failed === null,
  };
}

function dir(t) {
  const root = mkdtempSync(join(tmpdir(), "eldritch-evidence-guard-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

test("eight-check synthetic evidence can be stored, verified and appended", t => {
  const root = dir(t);
  assert.equal(recordCanaryEvidence(root, report()).number, 1);
  assert.equal(recordCanaryEvidence(root, report({ failed: "durable-identity" })).number, 2);
  const verified = verifyCanaryEvidence(root);
  assert.equal(verified.valid, true);
  assert.equal(verified.entries, 2);
  assert.equal(verified.latest.passed, false);
  assert.equal(verified.latest.mockedTransport, true);
  assert.equal(verified.signed, false);
});

test("six-check partial report remains recordable but cannot claim overall pass", t => {
  const root = dir(t);
  const partial = report({ worker: false });
  assert.equal(recordCanaryEvidence(root, partial).passed, false);
  assert.equal(verifyCanaryEvidence(root).entries, 1);
  assert.throws(() => recordCanaryEvidence(root, {
    ...partial, passed: true,
  }), /own gate/);
});

test("reject missing, substituted and rearranged required checks", t => {
  const root = dir(t);
  for (const mutate of [
    checks => checks[1] = { ...checks[1], name: "worker-not-admin" },
    checks => [checks[1], checks[0]] = [checks[0], checks[1]],
    checks => checks[3] = { ...checks[3], name: "durable-identity" },
  ]) {
    const forged = report();
    mutate(forged.checks);
    assert.throws(() => recordCanaryEvidence(root, forged),
      /required check|reordered checks/);
  }
  assert.equal(verifyCanaryEvidence(root).entries, 0);
});

test("reject passed checks contradicting HTTP status and forged request count", t => {
  const root = dir(t);
  for (const changes of [
    { check: "public-health", status: 503 },
    { check: "anonymous-admin-rejected", status: 200 },
    { check: "worker-not-admin", status: null },
  ]) {
    const forged = report();
    const item = forged.checks.find(x => x.name === changes.check);
    item.httpStatus = changes.status;
    assert.throws(() => recordCanaryEvidence(root, forged),
      /contradictory HTTP status/);
  }
  const short = report();
  short.remoteRequests = 6;
  assert.throws(() => recordCanaryEvidence(root, short), /own gate/);
  assert.equal(verifyCanaryEvidence(root).entries, 0);
});

test("existing canonical evidence still verifies; checksum changes fail closed", t => {
  const root = dir(t);
  recordCanaryEvidence(root, report());
  const file = join(root, "canary-evidence.json");
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  ledger.entries[0].report.checks[0].httpStatus = 503;
  writeFileSync(file, JSON.stringify(ledger));
  assert.throws(() => verifyCanaryEvidence(root), /chain integrity/);
  assert.throws(() => recordCanaryEvidence(root, report()), /chain integrity/);
});

test("reject symlinked evidence ledgers, including dangling links", t => {
  const root = dir(t);
  const destination = join(root, "other.json");
  writeFileSync(destination, "{}");
  const file = join(root, "canary-evidence.json");
  symlinkSync(destination, file);
  assert.throws(() => verifyCanaryEvidence(root), /bounded regular file/);
  assert.throws(() => recordCanaryEvidence(root, report()), /bounded regular file/);
  assert.equal(readFileSync(destination, "utf8"), "{}");
  rmSync(destination);
  assert.throws(() => verifyCanaryEvidence(root), /bounded regular file/);
});

test("oversized evidence file is rejected before JSON parsing", t => {
  const root = dir(t);
  const file = join(root, "canary-evidence.json");
  writeFileSync(file, "x".repeat(256 * 1024 + 1));
  assert.throws(() => verifyCanaryEvidence(root), /bounded regular file/);
  assert.throws(() => recordCanaryEvidence(root, report()), /bounded regular file/);
});

test("realpath check rejects evidence stored behind a symlink into public_html", t => {
  const root = dir(t);
  const webRoot = join(root, "public_html");
  mkdirSync(webRoot);
  const alias = join(root, "private-looking-alias");
  symlinkSync(webRoot, alias, "dir");
  const candidate = join(alias, "evidence");
  assert.throws(() => recordCanaryEvidence(candidate, report()),
    /public web roots/);
  assert.equal(existsSync(join(webRoot, "evidence", "canary-evidence.json")), false);
});
