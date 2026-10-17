// Offline, disposable replay benchmarking. No production state, network,
// user data, environment-provided data path or persistent benchmark ledger.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { birth, status } from "./runtime.mjs";
import { readJournal } from "./store.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import { hydrateReplay, createOrganismCheckpoint } from "./organism-checkpoint.mjs";
import * as gleam from "../build/dev/javascript/eldritch_native/eldritch_native.mjs";

const MAX_RECORDS = 8192;
const MAX_SAMPLES = 20;
const CHECKPOINT_ACK = "CREATE_TYPED_ORGANISM_CHECKPOINT";

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)),
    p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(3)),
    minMs: Number(sorted[0].toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}
function timeOperation(callback, samples) {
  for (let i = 0; i < 2; i++) callback();
  const values = [];
  for (let i = 0; i < samples; i++) {
    const before = performance.now();
    callback();
    values.push(performance.now() - before);
  }
  return percentiles(values);
}

// Each sample starts a fresh Node process, so this measures Node startup,
// module loading and the actual journal + typed replay workload together.
// The OS filesystem cache is not cleared; never claim this is cold disk I/O.
function measureFreshProcess(directory, samples, fullReplay) {
  const script = [
    'import { readJournal } from "./store.mjs";',
    'import { hydrateReplay } from "./organism-checkpoint.mjs";',
    'const events = readJournal(process.env.BENCH_DATA);',
    'const result = hydrateReplay(process.env.BENCH_DATA, events,',
    '  { fullReplay: ' + (fullReplay ? 'true' : 'false') + ' });',
    'if (!result.state.identity) process.exitCode = 1;',
  ].join("\n");
  return timeOperation(() => {
    const child = spawnSync(process.execPath,
      ["--input-type=module", "-e", script], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, BENCH_DATA: directory },
        timeout: 15000,
      });
    if (child.error || child.status !== 0) {
      throw Error("Fresh Node process replay benchmark failed");
    }
  }, Math.min(samples, 5));
}

function fixture(directory, count) {
  birth(directory);
  const at = 1_700_000_000_000;
  const entries = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      seq: i + 1, id: "benchmark-" + (i + 1),
      at: at + i,
      kind: i % 5 === 0 ? "discovery" : "heartbeat",
      magnitude: 1, key: "offline:benchmark:" + (i + 1),
    });
  }
  writeFileSync(join(directory, "chronicle.jsonl"),
    entries.map(event => JSON.stringify(event) + "\n").join(""), { mode: 0o600 });
  changeInterlock(directory, "paused", "PAUSE_ELDRITCH");
  const created = createOrganismCheckpoint(directory, CHECKPOINT_ACK);
  if (!created.fullReplayEquivalent) throw Error("Fixture checkpoint failed independent replay");
  return created;
}

export function benchmarkReplay({ count = 1024, samples = 7 } = {}) {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_RECORDS ||
      !Number.isSafeInteger(samples) || samples < 3 || samples > MAX_SAMPLES) {
    throw Error("Benchmark accepts 1–8192 records and 3–20 samples");
  }
  const directory = mkdtempSync(join(tmpdir(), "eldritch-replay-benchmark-"));
  try {
    const checkpoint = fixture(directory, count);
    const events = readJournal(directory);
    const full = hydrateReplay(directory, events, { fullReplay: true });
    const fast = hydrateReplay(directory, events);
    if (!isDeepStrictEqual(full.state, fast.state) ||
        gleam.status_line(full.state) !== gleam.status_line(fast.state) ||
        gleam.is_quarantined(full.state) !== gleam.is_quarantined(fast.state) ||
        fast.replayedEvents !== 0) {
      throw Error("Benchmark failed state equivalence gate");
    }

    const measured = {
      journalRead: timeOperation(() => readJournal(directory), samples),
      gleamTransitionsFull: timeOperation(
        () => hydrateReplay(directory, events, { fullReplay: true }), samples),
      typedCheckpointHydration: timeOperation(
        () => hydrateReplay(directory, events), samples),
      runtimeStatusIncludingJournal: timeOperation(
        () => status(directory), samples),
      freshNodeFullReplay: measureFreshProcess(directory, samples, true),
      freshNodeCheckpointReplay: measureFreshProcess(directory, samples, false),
    };
    return {
      schema: 1, isolatedFixture: true, offline: true, sourceHistoryRetained: true,
      count, samples, checkpointSequence: checkpoint.sequence,
      checkpointSuffixEvents: fast.replayedEvents,
      typedFullReplayEquivalent: true,
      measurements: measured,
      guidance: "Fresh-process timings include Node bootstrap and warm OS cache; these are observational, not CI performance guarantees.",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const output = benchmarkReplay({
      count: process.argv[2] === undefined ? 1024 : Number(process.argv[2]),
      samples: process.argv[3] === undefined ? 7 : Number(process.argv[3]),
    });
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Replay benchmark failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
