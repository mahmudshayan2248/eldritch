// Bounded, disposable comparison of monolithic archived-range inspection
// against optional physically segmented shadow copies. These two paths have
// different integrity scope; timing never authorizes safety-critical reads.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { birth } from "./runtime.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { readJournal } from "./store.mjs";
import { archiveJournal } from "./journal-checkpoints.mjs";
import {
  buildJournalRangeIndex, readIndexedArchivedRange,
} from "./journal-range-index.mjs";
import {
  materializePhysicalArchive, readPhysicalArchivedRange,
  verifyPhysicalArchive,
} from "./journal-physical-archive.mjs";

const MAX_COUNT = 2048;
const ACK_ARCHIVE = "ARCHIVE_ELDRITCH_JOURNAL";
const ACK_INDEX = "BUILD_JOURNAL_RANGE_INDEX";
const ACK_PHYSICAL = "BUILD_PHYSICAL_ARCHIVE_SEGMENTS";
function distribution(values) {
  const v = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(v[Math.floor(v.length / 2)].toFixed(3)),
    p95Ms: Number(v[Math.ceil(v.length * 0.95) - 1].toFixed(3)),
    minMs: Number(v[0].toFixed(3)),
    maxMs: Number(v.at(-1).toFixed(3)),
  };
}
function sample(callback, count) {
  for (let i = 0; i < 2; i++) callback();
  const observed = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    callback();
    observed.push(performance.now() - start);
  }
  return distribution(observed);
}

export function benchmarkPhysicalArchive({ count = 1024, samples = 5 } = {}) {
  if (!Number.isSafeInteger(count) || count < 256 || count > MAX_COUNT ||
      count % 256 !== 0 ||
      !Number.isSafeInteger(samples) || samples < 3 || samples > 10) {
    throw Error("Physical archive benchmark requires 256–2048 events in 256-event steps and 3–10 samples");
  }
  const dir = mkdtempSync(join(tmpdir(), "eldritch-physical-archive-bench-"));
  try {
    birth(dir);
    const events = Array.from({ length: count }, (_, i) => ({
      seq: i + 1, id: "physical-benchmark-" + (i + 1),
      at: 1_700_000_000_000 + i,
      kind: i % 4 ? "heartbeat" : "discovery", magnitude: 1,
      key: "physical-benchmark:" + i,
    }));
    writeFileSync(join(dir, "chronicle.jsonl"),
      events.map(x => JSON.stringify(x) + "\n").join(""), { mode: 0o600 });
    changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
    for (let n = 0; n < count / 256; n++) {
      const result = archiveJournal(dir, ACK_ARCHIVE, 256);
      if (result.archived !== 256) throw Error("Archive fixture count mismatch");
    }
    buildJournalRangeIndex(dir, ACK_INDEX);
    const built = materializePhysicalArchive(dir, ACK_PHYSICAL);
    if (!verifyPhysicalArchive(dir).typedReplayVerified) {
      throw Error("Physical segment source verification failed");
    }
    const start = count - 99;
    const old = readIndexedArchivedRange(dir, start, 100);
    const physical = readPhysicalArchivedRange(dir, start, 100);
    const original = readJournal(dir).slice(-100);
    if (JSON.stringify(old.events) !== JSON.stringify(original) ||
        JSON.stringify(physical.events) !== JSON.stringify(original) ||
        physical.fullHistoryVerified !== false ||
        physical.sourceArchiveFullyRead !== false) {
      throw Error("Physical archive benchmark failed full-authority equivalence");
    }
    return {
      schema: 1, offline: true, isolatedFixture: true,
      events: count, segments: built.segments, samples, selectedEvents: 100,
      authoritativeComparisonPassed: true,
      sourceHistoryRetained: true,
      measurements: {
        priorMonolithicArchiveRange: sample(
          () => readIndexedArchivedRange(dir, start, 100), samples),
        physicalSegmentRange: sample(
          () => readPhysicalArchivedRange(dir, start, 100), samples),
        fullAuthoritativeJournalRead: sample(
          () => readJournal(dir), Math.min(samples, 5)),
      },
      guidance: "Only the full-authority path audits all history; these are warm, observational timings.",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const output = benchmarkPhysicalArchive({
      count: process.argv[2] === undefined ? 1024 : Number(process.argv[2]),
      samples: process.argv[3] === undefined ? 5 : Number(process.argv[3]),
    });
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Physical archive benchmark failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
