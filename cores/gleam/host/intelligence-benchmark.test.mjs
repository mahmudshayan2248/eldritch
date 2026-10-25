import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkIntelligence } from "./intelligence-benchmark.mjs";

test("benchmark reports actual bounded measurements", () => {
  const result = benchmarkIntelligence({ iterations: 3, nodes: 4 });
  assert.equal(result.iterations, 3);
  assert.equal(result.derivedFacts, 3);
  assert.equal(result.selected, "conservative");
  assert.equal(result.executed, false);
  assert.ok(result.timingMs.p50 >= 0);
  assert.ok(result.timingMs.p95 >= result.timingMs.p50);
});
test("benchmark rejects oversized workloads", () => {
  assert.throws(() => benchmarkIntelligence({ iterations: 10001 }));
  assert.throws(() => benchmarkIntelligence({ nodes: 129 }));
});
