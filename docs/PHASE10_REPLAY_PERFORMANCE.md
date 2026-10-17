# Phase 10 — Journal-read reductions and startup/replay measurements

**Review branch:** `assistant/phase10-replay-performance`, based on
`assistant/phase10-typed-checkpoint-hydration`. Draft PR #8.

## Changes

The durable event log remains the source of truth. Previously, a routine
signal performed a full `readJournal()` before constructing the new event,
another full `readJournal()` inside `appendJournal()` for authoritative
sequence/integrity verification, and a third after the append to return a
status projection. Heartbeat ticks similarly reread the whole journal
after emitting a recovery event and/or heartbeat.

The runtime now reuses the in-memory array returned by the initial verified
journal read while under its existing exclusive filesystem lock. The array
is extended **only after** the append succeeds, and final status is derived
from this updated array. The durable `appendJournal()` path still does an
independent full read and verification before writing; concurrent writers
cannot bypass the existing lock or the journal high-water/archive checks.
Read-only `status()` always performs its own fresh journal validation.

Expected hot-journal file reads per operation in a controlled disposable
single-writer fixture:

| Operation | Previous | New |
|---|---:|---:|
| New signal and status | 3 | 2 |
| Duplicate signal and status | 2 | 1 |
| Heartbeat, not due | 1 | 1 |
| One due heartbeat and status | 3 | 2 |
| Due recovery + heartbeat and status | 5 | 3 |

These are **logical file-open/read counts**, not latency or total CPU
percentages. The new `replay-performance.test.mjs` uses a *separate Node
process* and an instrumented built-in filesystem read to assert exact
counts while leaving the application code and locks intact. The tests
also verify resulting event sequences, idempotent keys, and corruption
rejection.

`checkpoint status` and `checkpoint verify` no longer validate the same
checkpoint document and rehash its event prefix twice in a single request.
Full replay verification still independently reconstructs typed state
from all original events.

## Repeatable offline benchmark

From the checked-out `cores/gleam` directory after compiling Gleam:

```sh
gleam build --target javascript
node host/replay-benchmark.mjs 2048 7
```

The first argument is a synthetic event count from 1 through 8,192
(default 1,024). The second is a sample count from 3 through 20 (default
7). Each call creates an isolated, private `mkdtemp` directory in the OS
temporary filesystem, initializes a **new disposable organism**, writes
synthetic bounded deterministic events, creates and verifies a typed
checkpoint, measures, and removes the fixture. It ignores
`ELDRITCH_NATIVE_DATA`; no existing organism, host, domain or network
is accessed.

The output reports median, minimum, p95 and maximum observed milliseconds
for:

- `journalRead` — complete authoritative history parsing/verification;
- `gleamTransitionsFull` — full typed replay from Genesis on an already
  validated in-memory event array;
- `typedCheckpointHydration` — typed snapshot and exact event-prefix
  verification plus replay of post-checkpoint events;
- `runtimeStatusIncludingJournal` — complete runtime status projection
  with journal loading and memory summaries;
- `freshNodeFullReplay` / `freshNodeCheckpointReplay` — a **new** Node
  process per sample, including module loading and event validation.

Each benchmark checks that the two resulting typed organism states are
identical. Results are descriptive measurements, **not CI time budgets**
or performance promises. Fresh Node process measurements do not flush
the OS file cache and are not physical cold-boot timings; sample count,
hardware, Node/Gleam versions, filesystem and concurrent load affect
the results.

For appropriate comparisons, keep Node versions, workload and sample counts
the same. Values below a few milliseconds are especially sensitive to
measurement noise. The improvement being established deterministically
is fewer redundant history reads, not a universal acceleration factor.

## Safety and remaining bottlenecks

- The journal and archived prefix are still fully verified for every
  authoritative `readJournal()`; no history deletion is permitted.
- Existing typed snapshots must pass schema/version, identity,
  event-prefix digest and Gleam state proof gates. A damaged **present**
  checkpoint still fails closed. `checkpoint verify` and snapshot restore
  continue doing independent full replay.
- The single-host filesystem lock, emergency stop, worker fencing and
  behavior-approval controls are unchanged.
- Repeated `readJournal()` still dominates durable signal append for large
  histories, and retained full-history checks impose O(N) startup work.
  This patch explicitly declines to weaken that protection for speed.
- No cross-host consistency, physical power-loss behavior, or production
  deployment has been tested or authorized.


## Example CI measurements — October 17, 2026

GitHub Actions JavaScript job in run `39044584118` measured a newly
constructed disposable fixture with **2,048 synthetic events**,
**five samples** per warm operation, and three-to-five fresh-process
measurements. Median observed milliseconds:

| Measured operation | Median, ms | p95, ms |
|---|---:|---:|
| Full journal read and integrity validation | 4.298 | 5.475 |
| Full Gleam transitions on preloaded events | 1.324 | 1.496 |
| Typed checkpoint hydration on preloaded events | 1.177 | 1.226 |
| Runtime status including journal validation | 5.055 | 7.309 |
| Fresh Node process, journal + full state replay | 63.337 | 90.506 |
| Fresh Node process, journal + checkpoint replay | 56.463 | 57.240 |

In this **specific** run, the process-startup median was approximately
6.9 ms lower when hydrating a checkpoint. This one measurement does
not establish a reproducible performance ratio or a persistent
speedup across platforms. It includes Node startup and cached
filesystem reads, and the fixture has **zero post-checkpoint events**,
which is the best case for snapshot hydration. Smaller journals or
older checkpoints may produce different or even reversed results.
No performance assertions are made in CI; it checks functional
correctness and prints observational evidence only.

Both Gleam matrix jobs and all **180 Node tests** completed
successfully in that CI run. The preceding run also showed a sporadic
network-failure drill timing failure unrelated to the benchmark's
journal-count regression; the following full run passed. Do not
treat a single green CI run as proof of stress or power-loss safety.
