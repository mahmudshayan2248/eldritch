# ELDRITCH Phase 17 — owner-approved durable task graphs

Phase 17 integrates the **single-file Phase 16 DAG compiler** with the existing
single-coordinator, fenced mesh job ledger. This is a controlled execution
bridge, not autonomous unsupervised scheduling.

## What changed

An operator supplies a bounded JSON plan (maximum 32 nodes) containing exactly
the `id` and `nodes` fields. Each node is a Phase 16 DAG node with a
`type`, explicit `input`, optional dependencies and declared cost. Only two
existing deterministic, no-side-effect worker operations are allowed:

- `numeric_profile`: `{"samples":[1,3,5]}`
- `text_analysis`: `{"text":"Owner-approved text"}`

All other Phase 16 task types (including model, network, shell, and unsupported
journal actions) are rejected at this bridge. Numeric and text payloads are
validated by the **same `validateWork`** used by the real mesh workers.

No code-generation, shell execution, arbitrary URL retrieval, model inference,
worker provisioning or automatic task dispatch is introduced.

## Operator workflow

First initialize ELDRITCH normally in a private local directory. Create a plan
file, for example `my-plan.json`:

```json
{
  "id": "review-2026",
  "nodes": [
    {"id":"first","type":"numeric_profile","input":{"samples":[2,4,6]}},
    {"id":"second","type":"text_analysis","input":{"text":"Approved local text"},"dependsOn":["first"]}
  ]
}
```

Inspect without writing anything:

```sh
cd cores/gleam
node host/cli.mjs mesh plan dry-run my-plan.json
```

Explicitly stage, then dispatch at most four eligible nodes per operator tick:

```sh
node host/cli.mjs mesh plan stage my-plan.json STAGE_APPROVED_MESH_PLAN
node host/cli.mjs mesh plan list
node host/cli.mjs mesh plan inspect review-2026
node host/cli.mjs mesh plan dispatch review-2026 DISPATCH_APPROVED_MESH_PLAN 4
```

The operator must run `dispatch` again *after* an authorized existing worker
finishes a predecessor. The bridge has no timer, cron, implicit retries or
automatic owner approval. Workers use the **existing** claim, lease, fence and
completion paths; the bridge never assigns a worker or reads their tokens.
The mesh's existing worker retry/backoff rules, not the Phase 16 pure replay
`retries` field, govern failed operations; DAG replay retries are rejected.

## Atomicity and crash behavior

A staged plan, its immutable compiled digest, dispatched-node idempotency keys,
associated jobs and audit entries live in the **same atomic `mesh-state.json`**
as existing lease fences and recovery receipts. Operator dispatch holds the
existing local exclusive file lock, checks the safety interlock and reserves
job/audit capacity **before** enqueuing any part of a batch.

Repeated staging of an identical plan is idempotent. Plan-ID reuse with different
content fails. Repeating a dispatch after restart cannot redispatch a committed
node. Only a verified `done` dependency unlocks its child; cancelled/dead
predecessors block descendants. Archived terminal jobs remain visible to the
dependency engine and idempotency checks.

Limits: 8 staged plans, 32 nodes/plan, 8 queued nodes/operator tick. The
existing mesh limits remain 256 jobs, 16 workers, 2,048 active audit entries.
Stopping ELDRITCH blocks staging and dispatch. Read-only inspection still works.

## Verification

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase16-capabilities.test.mjs host/phase16-single-file.test.mjs host/phase17-task-plans.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

All tests use disposable local data and authorized deterministic workers; no
production changes, web requests or deployments are involved. There is **no
multi-host coordinator consensus**, transaction across distinct machines or
physical failure verification. Phase 16's 10,223-line source remains a single
unmodified file and earlier draft PRs remain unmerged.
