import test from "node:test";
import assert from "node:assert/strict";
import { proposeRevision, sourceDigest } from "./intelligence-self-revision.mjs";
import { evaluateRevision } from "./intelligence-revision-evaluator.mjs";
const path = "cores/gleam/host/intelligence-planner.mjs";
const original = "export const score = x => x;";
const proposal = () => proposeRevision({
  path, original, replacement: "export const score = x => x + 1;",
  rationale: "Improve measured planning score", expectedSha256: sourceDigest(original),
});
test("produces a review-only revision proposal", () => {
  const result = proposal();
  assert.equal(result.applied, false);
  assert.equal(result.requiresHumanApproval, true);
  assert.notEqual(result.beforeSha256, result.afterSha256);
});
test("rejects unauthorized paths and stale source hashes", () => {
  assert.throws(() => proposeRevision({
    path: "../secrets", original, replacement: "x", rationale: "Untrusted path",
    expectedSha256: sourceDigest(original),
  }));
  assert.throws(() => proposeRevision({
    path, original, replacement: "x", rationale: "Source mismatch",
    expectedSha256: "0".repeat(64),
  }));
});
test("accepts measured improvements for review only", () => {
  const result = evaluateRevision(proposal(),
    { score: 0.6, p95Ms: 10, testsPassed: true },
    { score: 0.7, p95Ms: 9, testsPassed: true });
  assert.equal(result.outcome, "eligible_for_operator_review");
  assert.equal(result.applied, false);
});
test("rejects failing tests or latency regressions", () => {
  const baseline = { score: 0.6, p95Ms: 10, testsPassed: true };
  const result = evaluateRevision(proposal(), baseline,
    { score: 0.8, p95Ms: 20, testsPassed: false });
  assert.equal(result.outcome, "rejected");
});
