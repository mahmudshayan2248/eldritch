// Operator-run, local-only intelligence command. No HTTP server or task dispatch.
// Usage: node host/intelligence-cli.mjs <data-directory> <request.json>
import { readFileSync } from "node:fs";
import { evaluateStoredKnowledge } from "./intelligence-cycle.mjs";
if (process.argv.length !== 4) {
  process.stderr.write("Usage: node host/intelligence-cli.mjs <data-directory> <request.json>\n");
  process.exitCode = 2;
} else {
  try {
    const raw = readFileSync(process.argv[3], "utf8");
    if (Buffer.byteLength(raw) > 262144) throw Error("Request exceeds 256 KiB");
    const input = JSON.parse(raw);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw Error("Expected JSON object");
    const result = evaluateStoredKnowledge(process.argv[2], input);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Intelligence evaluation failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
