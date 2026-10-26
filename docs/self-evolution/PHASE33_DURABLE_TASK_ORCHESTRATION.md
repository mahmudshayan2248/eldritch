# Phase 33 — Durable multi-task orchestration

Phase 33 is a substantial operational extension of ELDRITCH's experimental
intelligence core. Instead of executing one proof-authorized operation at a
time, ELDRITCH now supports **durable batches of real generated-code tasks**,
with idempotency keys, immutable inputs, bounded scheduling, per-task
reservations, partial progress, independent verification, and crash quarantine.

## What is implemented

- **Idempotent batch registration:** Each batch has a stable, user-chosen
  idempotency key. Repeating the same registration returns its existing
  record; reusing the key with different inputs fails closed.
- **Bounded task graph:** Each batch contains 1–32 numeric telemetry tasks.
  Each task accepts up to 4,096 finite numbers. Unsupported operations and
  unbounded requests are rejected.
- **Persistent reservations:** Before running generated code, ELDRITCH
  records a unique task-start event in its hash-chained experimental journal.
  This prevents later workers from mistaking started work for untouched work.
- **Proof-backed execution:** The production executor uses the Phase 29
  evidence-based planner, the Phase 28 generated backward-chaining engine,
  and the Phase 30 Docker-isolated generated capability runtime.
- **Independent result verification:** The actual numeric result is checked
  against a separate host-side sum, then its durable Phase 30 receipt is
  independently audited before a batch item is marked verified.
- **Crash recovery without duplicate side effects:** An item reserved
  before a crash but lacking a terminal outcome is quarantined. It is never
  automatically retried. Other *never-started* items may continue.
- **Partial resume:** Completed, failed and quarantined items are skipped
  on subsequent runs; only pending items are scheduled.
- **Batch audit:** Every verified result is linked back to a durable,
  independently validated proof-execution receipt.
- **GitHub-hosted execution:** The remote workflow runs a real three-task
  batch in Docker, checks outputs and receipts, and persists state.

## CLI

From `cores/gleam`, with a local experimental state directory:

```sh
cat > /tmp/eldritch-batch.json <<'JSON'
{
  "key": "productionlike-telemetry-batch-001",
  "tasks": [
    {"goal":"performance-metrics","values":[4,8,15,16,23,42]},
    {"goal":"performance-metrics","values":[1,2,3,4,5]},
    {"goal":"performance-metrics","values":[100,-20,7]}
  ]
}
JSON

node host/intelligence-development-cli.mjs batch-register \
  /path/to/store /tmp/eldritch-batch.json
node host/intelligence-development-cli.mjs batch-inspect \
  /path/to/store productionlike-telemetry-batch-001
node host/intelligence-development-cli.mjs batch-reconcile \
  /path/to/store productionlike-telemetry-batch-001
node host/intelligence-development-cli.mjs batch-reconcile \
  /path/to/store productionlike-telemetry-batch-001 --apply
node host/intelligence-development-cli.mjs batch-run \
  /path/to/store productionlike-telemetry-batch-001 3
node host/intelligence-development-cli.mjs batch-audit \
  /path/to/store productionlike-telemetry-batch-001
```

The expected outputs for the example are `108`, `15` and `87`.
Those results are only considered verified after **actual generated-code
execution and independent receipt validation**.

## Recovery semantics

The orchestrator is *at-most-once automatic dispatch*, not magical
exactly-once execution. A crash may occur after an operation completes but
before the durable receipt is written. In that situation the task is
quarantined as uncertain rather than silently replayed. Quarantine preserves
safety at the cost of requiring a separate explicit resolution path.

A successful item is never executed again simply because the same batch is
resubmitted. A failed item is recorded as failed and is not automatically
retried. An in-flight item blocks resume until it has been explicitly
quarantined. The system does not currently support external side-effecting
tools, arbitrary natural-language goals, cross-machine transactional
locking, or unbounded parallelism.

## Tests and verification

`intelligence-task-orchestrator.test.mjs` tests duplicate registrations,
key conflicts, partial resume, no replay, failed operations, simulated
crashes, quarantine, forged outcomes and input bounds.

GitHub Actions executes the real three-task batch with accepted generated
code and Docker isolation. The workflow requires all three numeric outputs
and validates all three independently recorded proof receipts before
marking the run successful.

**Security:** The generated code remains read-only, networkless, unprivileged
and experimental. This phase does not automatically merge generated
modules into production or grant new tool privileges.
