# Phase 34 — Dependency-aware autonomous execution and proof DAG

Phase 34 extends the real Phase 33 persistent batch executor with **dependency
graphs**, independently checked prerequisite ordering, cascading failure
blocking and deterministic resumable scheduling.

## Major deliverables

1. **Dependency DAG compiler.** Every task may declare `dependsOn`, an array
   of zero-based task indexes. Edges must point to earlier tasks, enforcing
   acyclicity and a deterministic topological order. The graph supports up to
   32 nodes and 256 edges. Invalid, duplicate, self, cyclic/future or
   out-of-bounds edges are rejected before registration.
2. **Proof-gated readiness.** A task is eligible to execute only after every
   declared prerequisite has a durable `verified` receipt. Its reservation
   is recorded after the prerequisites' completion records.
3. **Cascading failure isolation.** If a dependency fails, is quarantined,
   or is blocked, all downstream dependents are recorded as `blocked`.
   Independent branches can still execute.
4. **Crash-safe resume.** An in-flight reservation after a crash must first
   be quarantined. No uncertain operation is automatically replayed.
   The dependency graph is then reevaluated to block affected descendants.
5. **Independent chronology audit.** A separate graph auditor checks that
   each verified task's prerequisites were verified **before** its own
   reservation. It also checks that every blocked task has an earlier
   failed/quarantined/blocked dependency. Forged dependency ordering fails
   the audit.
6. **Backward-compatible persistent batches.** Existing Phase 33 batches
   without `dependsOn` retain their original durable payload hashes and
   idempotency keys. They are interpreted as dependency-free graphs.
7. **Cloud execution.** GitHub Actions executes five actual Docker-isolated,
   proof-authorized numeric tasks, with partial resume and independent
   audit of each generated-code execution receipt.

## Example

```json
{
  "key": "phase34-real-dependency-example",
  "tasks": [
    {"goal":"performance-metrics","values":[4,8],"dependsOn":[]},
    {"goal":"performance-metrics","values":[10,20],"dependsOn":[0]},
    {"goal":"performance-metrics","values":[2,3],"dependsOn":[0]},
    {"goal":"performance-metrics","values":[7,11],"dependsOn":[1,2]},
    {"goal":"performance-metrics","values":[100],"dependsOn":[]}
  ]
}
```

The five task results are `12`, `30`, `5`, `18` and `100`.
Dependencies are **execution prerequisites**, not automatic dataflow.
Each task consumes its own declared numeric input. Transforming outputs
of parent tasks into child inputs requires a future typed dataflow phase.

## CLI

```sh
cd cores/gleam
node host/intelligence-development-cli.mjs batch-register STORE batch.json
node host/intelligence-development-cli.mjs batch-run STORE phase34-real-dependency-example 2
node host/intelligence-development-cli.mjs batch-run STORE phase34-real-dependency-example 5
node host/intelligence-development-cli.mjs batch-audit STORE phase34-real-dependency-example
```

## Safety and limits

This phase is not a general distributed scheduler. It has no external
side-effecting actions, unrestricted code execution, distributed transactional
locks, unbounded concurrency, or automatic replay of uncertain operations.
Generated capabilities remain in read-only networkless Docker, with
independent proof and result verification.

The graph compiler and auditor are deterministic trusted code, not
self-generated. ELDRITCH's accepted generated reasoning engine continues
to authorize the underlying generated capabilities.
