# Phase 32 — Fail-closed recovery of interrupted autonomous executions

ELDRITCH now reconciles proof-guided execution decisions left incomplete by
runner crashes, machine restarts or interrupted processes.

The recovery system **never re-executes** an uncertain generated operation.
It first audits the append-only experiment journal for orphan, duplicate,
invalid and incomplete outcomes. If any unexpected integrity problem exists,
it refuses recovery rather than hiding the problem.

For an interrupted decision with no terminal event, it appends a durable
`proof-execution-failed` record with reason
`interrupted-before-durable-verification` and a
`reexecuted: false` marker. It then runs the independent Phase 31 ledger
audit and requires a clean result. Running reconciliation repeatedly is
idempotent: completed decisions are not altered.

## Commands

```sh
cd cores/gleam
# Read-only preview
node host/intelligence-development-cli.mjs recover-proof-executions /path/to/store
# Explicitly append fail-closed terminal outcomes for incomplete decisions
node host/intelligence-development-cli.mjs recover-proof-executions /path/to/store --apply
# Independently verify all receipts and reconciled outcomes
node host/intelligence-development-cli.mjs audit-execution-ledger /path/to/store
```

The remote GitHub Actions workflow previews recovery, applies it before
starting new proof-guided tasks, and independently audits the result.
Generated code is not granted new privileges, network access or filesystem
writes.

This phase deliberately does **not** implement automatic retry of uncertain
operations, because the prior operation might have completed without
persisting its receipt. Any future retry mechanism must establish
idempotency at the side-effect boundary first.
