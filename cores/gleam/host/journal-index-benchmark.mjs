// Read-only benchmark of a rebuildable, verified physical hot-log index.
// No live organism, user file, network request or persistent state involved.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { birth } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { buildJournalRangeIndex, readIndexedHotRange,
  verifyJournalRangeIndex } from "./journal-range-index.mjs";

const MAX_COUNT = 8192;
const ACK = "BUILD_JOURNAL_RANGE_INDEX";

function distribution(numbers) {
  const ordered = [...numbers].sort((a, b) => a - b);
  return {
    medianMs: Number(ordered[Math.floor(ordered.length / 2)].toFixed(3)),
    p95Ms: Number(ordered[Math.ceil(ordered.length * 0.95) - 1].toFixed(3)),
    minMs: Number(ordered[0].toFixed(3)),
    maxMs: Number(ordered.at(-1).toFixed(3)),
  };
}
function sample(fn, runs) {
  for (let i = 0; i < 2; i++) fn();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  return distribution(times);
}

export function benchmarkJournalIndex({ count = 2048, samples = 7 } = {}) {
  if (!Number.isSafeInteger(count) || count < 200 || count > MAX_COUNT ||
      !Number.isSafeInteger(samples) || samples < 3 || samples > 20) {
    throw Error("Index benchmark requires 200–8192 events and 3–20 samples");
  }
  const dir = mkdtempSync(join(tmpdir(), "eldritch-index-bench-"));
  try {
    birth(dir);
    const records = Array.from({ length: count }, (_, i) => ({
      seq: i + 1, id: "bench-index-" + (i + 1),
      at: 1_700_000_000_000 + i,
      kind: i % 3 === 0 ? "discovery" : "heartbeat",
      magnitude: 1, key: "index:benchmark:" + i,
    }));
    writeFileSync(join(dir, "chronicle.jsonl"),
      records.map(record => JSON.stringify(record) + "\n").join(""), { mode: 0o600 });
    changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
    const built = buildJournalRangeIndex(dir, ACK);
    const start = count - 99;
    const authoritative = readJournal(dir).slice(start - 1, start + 99);
    const selected = readIndexedHotRange(dir, start, 100);
    if (JSON.stringify(selected.events) !== JSON.stringify(authoritative) ||
        selected.fullHistoryVerified !== false ||
        !verifyJournalRangeIndex(dir).fullHistoryVerified) {
      throw Error("Index benchmark failed independent authority comparison");
    }
    return {
      schema: 1, isolatedFixture: true, offline: true, count, samples,
      queryEvents: 100, indexChunks: built.chunks,
      authoritativeComparisonPassed: true,
      selectiveReadScope: "selected-physical-chunks",
      measurements: {
        fullJournalThenTail: sample(
          () => readJournal(dir).slice(-100), samples),
        verifiedIndexedRange: sample(
          () => readIndexedHotRange(dir, start, 100), samples),
        independentFullIndexAudit: sample(
          () => verifyJournalRangeIndex(dir), Math.min(samples, 5)),
      },
      guidance: "Run-specific warm-filesystem observations; selected ranges are not a full-history audit.",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = benchmarkJournalIndex({
      count: process.argv[2] === undefined ? 2048 : Number(process.argv[2]),
      samples: process.argv[3] === undefined ? 7 : Number(process.argv[3]),
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Journal index benchmark failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
