import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePlacement } from "./phase26-placement.mjs";

const now = 100_000;
const job = { id: "task-1", priority: 80, requiredCapabilities: ["compute"] };
const worker = (id, overrides = {}) => ({
  id, approved: true, interlock: "run", connected: true, leaseValid: true,
  observedAt: now - 100, load: 0.2, queueDepth: 1,
  capabilities: ["compute"], ...overrides,
});

test("selects least-loaded eligible worker without dispatching", () => {
  const result = evaluatePlacement(job, [worker("b", { load: 0.8 }), worker("a")], { now });
  assert.equal(result.status, "proposed");
  assert.equal(result.selected, "a");
  assert.equal(result.requiresApproval, true);
  assert.equal(result.candidates.length, 2);
});
test("fails closed on stale, unapproved, stopped or disconnected workers", () => {
  const workers = [
    worker("stale", { observedAt: now - 31_000 }),
    worker("unapproved", { approved: false }),
    worker("stopped", { interlock: "stop" }),
    worker("offline", { connected: false }),
    worker("unleased", { leaseValid: false }),
  ];
  assert.equal(evaluatePlacement(job, workers, { now }).status, "blocked");
});
test("enforces required capabilities and deterministic tie breaks", () => {
  const result = evaluatePlacement(job, [
    worker("z"), worker("a"), worker("wrong", { capabilities: ["storage"] }),
  ], { now });
  assert.equal(result.selected, "a");
  assert.deepEqual(result.candidates.map(x => x.workerId), ["a", "z"]);
});
test("rejects malformed inputs and invalid telemetry", () => {
  assert.equal(evaluatePlacement({ ...job, priority: NaN }, [], { now }).status, "invalid");
  assert.equal(evaluatePlacement(job, [worker("x", { load: NaN })], { now }).status, "blocked");
  assert.equal(evaluatePlacement(job, [worker("x", { observedAt: now + 1 })], { now }).status, "blocked");
});
test("ignores duplicate worker identifiers", () => {
  const result = evaluatePlacement(job, [worker("x"), worker("x", { load: 0 })], { now });
  assert.equal(result.candidates.length, 1);
});
