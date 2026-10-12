// Package an already-built Gleam -> JS application for managed Node hosting.
// Runs locally; NO deployment is performed.
import {
  cpSync, existsSync, mkdirSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  "ELDRITCH_NATIVE_WEB_MODE=1",
  "ELDRITCH_NATIVE_HOST=0.0.0.0",
  "ELDRITCH_NATIVE_TOKEN=GENERATE_YOUR_OWN_64_PLUS_CHARACTER_SECRET",
  "ELDRITCH_NATIVE_POLL_MS=5000",
  "",
].join("\n"), { mode: 0o600 });
console.log("Deployment candidate created at:", output);
console.log("Contains compiled Gleam JavaScript, host adapter, and package.json.");
console.log("Review data persistence and environment settings before any Hostinger upload.");
