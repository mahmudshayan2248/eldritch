// Isolated candidate verification: disposable copy, no edits to source tree.
// Only operator-supplied proposals. No network, shell, deployment, or promotion.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { sourceDigest } from "./intelligence-self-revision.mjs";

export function verifyCandidateInSandbox(root, proposal, {
  timeoutMs = 30000, tests = ["host/intelligence-core.test.mjs",
    "host/intelligence-cycle.test.mjs",
    "host/intelligence-self-revision.test.mjs"],
} = {}) {
  if (typeof root !== "string" || !proposal ||
      proposal.kind !== "code_revision_proposal" ||
      proposal.applied !== false || proposal.requiresHumanApproval !== true ||
      !/^cores\/gleam\/host\/intelligence-[a-z0-9-]+\.mjs$/.test(proposal.path) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000 ||
      !Array.isArray(tests) || tests.length < 1 || tests.length > 30 ||
      !tests.every(t => /^host\/intelligence-[a-z0-9-]+\.test\.mjs$/.test(t)))
    throw Error("Invalid sandbox verification request");
  const sourceRoot = resolve(root);
  const target = resolve(sourceRoot, proposal.path);
  if (relative(sourceRoot, target).startsWith("..")) throw Error("Unsafe path");
  const original = readFileSync(target, "utf8");
  if (sourceDigest(original) !== proposal.beforeSha256 ||
      sourceDigest(proposal.replacement) !== proposal.afterSha256)
    throw Error("Revision hash mismatch");
  const temp = mkdtempSync(join(tmpdir(), "eldritch-review-"));
  try {
    const copyRoot = join(temp, "project");
    // Copy only the host modules needed for offline Node verification.
    const sourceHost = join(sourceRoot, "cores/gleam/host");
    cpSync(sourceHost, join(copyRoot, "cores/gleam/host"), {
      recursive: true, filter: p => !p.includes("/node_modules/") &&
        !p.includes("/.eldritch-native/") && !p.includes("/.git/"),
    });
    const destination = join(copyRoot, proposal.path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, proposal.replacement, { flag: "w", mode: 0o600 });
    const output = spawnSync(process.execPath, ["--test", ...tests], {
      cwd: join(copyRoot, "cores/gleam"), timeout: timeoutMs,
      encoding: "utf8", maxBuffer: 512000,
      env: { PATH: process.env.PATH, HOME: temp, TMPDIR: temp,
        NODE_OPTIONS: "--no-warnings" },
    });
    return {
      schema: 1, mode: "candidate-test-only", passed: output.status === 0 &&
        !output.error, exitCode: output.status,
      timedOut: output.error?.code === "ETIMEDOUT",
      stdoutTail: (output.stdout || "").slice(-3000),
      stderrTail: (output.stderr || "").slice(-3000),
      appliedToSource: false, requiresHumanApproval: true,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
