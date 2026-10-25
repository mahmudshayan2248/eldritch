// Controlled self-revision: deterministic proposals, never self-apply.
// Source changes are restricted to operator-provided text and approved paths.
import { createHash } from "node:crypto";
const digest = s => createHash("sha256").update(s).digest("hex");
const safePath = p => typeof p === "string" &&
  /^cores\/gleam\/host\/intelligence-[a-z0-9-]+\.mjs$/.test(p) &&
  !p.endsWith(".test.mjs");
export function proposeRevision({ path, original, replacement, rationale,
  expectedSha256, maxChangedBytes = 8192 }) {
  if (!safePath(path) || typeof original !== "string" ||
      typeof replacement !== "string" || typeof rationale !== "string" ||
      rationale.length < 8 || rationale.length > 2000 ||
      !Number.isSafeInteger(maxChangedBytes) || maxChangedBytes < 1 ||
      maxChangedBytes > 65536 || typeof expectedSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedSha256))
    throw Error("Invalid revision proposal");
  if (digest(original) !== expectedSha256) throw Error("Source hash mismatch");
  if (original === replacement) throw Error("No source changes proposed");
  if (Buffer.byteLength(replacement) > 262144 ||
      Math.abs(Buffer.byteLength(replacement) - Buffer.byteLength(original)) > maxChangedBytes)
    throw Error("Revision exceeds size budget");
  return {
    schema: 1, kind: "code_revision_proposal", path, rationale,
    beforeSha256: expectedSha256, afterSha256: digest(replacement),
    replacement, requiresHumanApproval: true,
    applied: false, executable: false,
    gates: ["operator_review", "isolated_tests", "regression_suite",
      "explicit_commit_approval", "rollback_reference"],
  };
}
export function sourceDigest(source) {
  if (typeof source !== "string") throw Error("Expected source text");
  return digest(source);
}
