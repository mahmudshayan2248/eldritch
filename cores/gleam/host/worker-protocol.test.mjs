import test from "node:test";
import assert from "node:assert/strict";
import { validateClaim, validateCompletion } from "./worker-protocol.mjs";
import { workOnce } from "./worker.mjs";

const claim = {
  coordinatorMs: 1000,
  job: { id: "job-one", leaseId: "receipt-one", fence: 1,
    expiresAt: 61000, spec: { type: "text_analysis", text: "bounded work" } },
};

test("claims distinguish explicit idle from missing or malformed data", () => {
  assert.equal(validateClaim({ coordinatorMs: 0, job: null }), null);
  for (const value of [null, undefined, [], {}, { job: null },
    { coordinatorMs: 0 }, { coordinatorMs: -1, job: null }]) {
    assert.throws(() => validateClaim(value), /claim/);
  }
});

test("lease validation rejects expiry, invalid fences and oversized identifiers", () => {
  assert.equal(validateClaim(claim), claim.job);
  for (const patch of [
    { fence: 0 }, { fence: -1 }, { fence: 1.5 }, { expiresAt: 1000 },
    { expiresAt: 61001 }, { id: "" }, { id: "x".repeat(129) },
    { leaseId: null }, { leaseId: "" }, { expiresAt: Infinity },
  ]) {
    assert.throws(() => validateClaim({ ...claim, job: { ...claim.job, ...patch } }), /lease/);
  }
});

test("completion acknowledges only the exact finished job", () => {
  const receipt = { duplicate: false, job: { id: "job-one", state: "done" } };
  assert.equal(validateCompletion(receipt, "job-one"), receipt);
  for (const value of [undefined, {}, { ...receipt, duplicate: 1 },
    { ...receipt, job: { id: "other", state: "done" } },
    { ...receipt, job: { id: "job-one", state: "leased" } }]) {
    assert.throws(() => validateCompletion(value, "job-one"), /acknowledgement/);
  }
});

test("worker never reports completion for an empty successful HTTP response", async () => {
  const calls = [];
  await assert.rejects(workOnce({
    url: "http://127.0.0.1:1234", workerId: "worker-test", token: "a".repeat(64),
    fetchImpl: async url => {
      calls.push(url);
      return new Response(JSON.stringify({ data: url.endsWith("/claim") ? claim : {} }));
    },
  }), /acknowledgement/);
  assert.equal(calls.length, 3);
});
