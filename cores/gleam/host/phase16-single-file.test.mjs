// Guard the deliberate Phase 16 one-file distribution contract.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as single from "./phase16-single-file.mjs";

test("Phase 16 implementation is a single self-contained ES module with >=10K source lines", () => {
  const file = fileURLToPath(new URL("./phase16-single-file.mjs", import.meta.url));
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
  assert.ok(lines >= 10_000, "Only " + lines + " source lines");
  assert.equal(lines, 10_223);
  assert.equal(source.match(/^import\s/gm)?.length, 1);
  assert.equal(source.includes("from \"../phase16-record-schema.mjs\""), false);
  assert.equal(Object.keys(single).length, 274);
});

test("Phase 16 single-file exports are executable with no separate source modules", () => {
  const families = [single.meshContracts, single.recoveryContracts,
    single.planningContracts, single.memoryContracts, single.securityContracts,
    single.networkContracts, single.operationsContracts,
    single.intelligenceContracts];
  assert.equal(families.length, 8);
  assert.equal(families.reduce((sum, family) => sum + Object.keys(family).length, 0), 64);
  const schema = single.meshContracts.workerHeartbeat;
  const record = Object.fromEntries(schema.entries.filter(field => field.required)
    .map(field => [field.name, field.kind === "flag" ? false :
      field.kind === "integer" ? 0 : ""]));
  assert.equal(single.validateRecord(schema, record).ok, true);
  const plan = single.compilePlan({
    id: "phase16-single",
    nodes: [{ id: "observe", type: "mesh_health" }],
  });
  assert.equal(single.verifyCompiledPlan(plan), true);
  assert.deepEqual(single.nextRunnable(plan, single.replayPlan(plan, [])), ["observe"]);
});
