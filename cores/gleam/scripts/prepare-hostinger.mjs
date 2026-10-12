// Package an already-built Gleam -> JS application for managed Node hosting.
// Runs locally; NO deployment is performed.
import {
  cpSync, existsSync, mkdirSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createReleaseManifest, verifyRelease } from "../host/release-manifest.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(root, "build", "dev", "javascript");
const output = join(root, "dist", "hostinger");
if (!existsSync(join(build, "eldritch_native", "eldritch_native.mjs"))) {
  throw new Error("Compile first: gleam build --target javascript");
}
rmSync(output, { recursive: true, force: true });
mkdirSync(join(output, "build", "dev"), { recursive: true });
cpSync(join(root, "host"), join(output, "host"), { recursive: true });
cpSync(build, join(output, "build", "dev", "javascript"), {
  recursive: true,
});
cpSync(join(root, "package.json"), join(output, "package.json"));
writeFileSync(join(output, ".env.example"), [
  "ELDRITCH_NATIVE_DATA=/absolute/private/persistent/eldritch",
  "ELDRITCH_NATIVE_WEB_MODE=0",
  "ELDRITCH_NATIVE_HOST=127.0.0.1",
  "ELDRITCH_NATIVE_TOKEN=",
  "ELDRITCH_NATIVE_POLL_MS=5000",
  "ELDRITCH_RELEASE_ROOT=/absolute/path/to/deployed/eldritch-node-app",
  "ELDRITCH_HOSTING_PERSISTENCE_VERIFIED=0",
  "ELDRITCH_HOSTING_TLS_VERIFIED=0",
  "ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED=0",
  "ELDRITCH_HOSTING_CRON_VERIFIED=0",
  "",
].join("\n"), { mode: 0o600 });
const report = createReleaseManifest(output, {
  sourceCommit: process.env.GITHUB_SHA || "unrecorded",
});
verifyRelease(output);
console.log("Deployment candidate created at:", output);
console.log("Verified release content hash:", report.contentHash);
console.log("Contains compiled Gleam JavaScript, host adapter, and package.json.");
console.log("SECURITY: external binding is disabled and the admin token is empty in the example.");
console.log("Run node host/cli.mjs ops preflight and verify all hosting constraints before web-mode opt-in.");
console.log("Attestation environment flags are never proof of actual Hostinger behavior.");
