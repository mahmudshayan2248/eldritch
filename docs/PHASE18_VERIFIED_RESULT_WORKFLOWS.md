# Phase 18 — durable verified-result workflows

Phase 18 builds on the single-file Phase 16 DAG compiler and Phase 17 durable mesh adapter. An operator can stage a **bounded, multi-step workflow** in which a later numeric task uses verified numeric fields produced by an earlier job. There is no unattended scheduler, arbitrary shell or network execution, new worker credential, or model integration.

## Example

Write a JSON file, `workflow.json`:

```json
{
  "id": "analysis-2026",
  "nodes": [
    {
      "id": "profile",
      "type": "numeric_profile",
      "input": { "samples": [3, 9, 15, 21] }
    },
    {
      "id": "followup",
      "type": "numeric_profile",
      "dependsOn": ["profile"],
      "binding": {
        "source": "profile",
        "fields": ["min", "max", "mean"]
      }
    }
  ]
}
```

The second node is not submitted until the first mesh job reaches `done`. The coordinator **recomputes and verifies** the first job's deterministic result before constructing `followup` as a new `numeric_profile` job. Result values are bounded by the existing mesh validator, so an out-of-range or forged result fails closed.

Allowed bindings:

- Upstream `numeric_profile`: `min`, `max`, `mean`, `variance`, `count`
- Upstream `text_analysis`: `wordCount`, `uniqueWords`, `characters`

A binding requires the source node in `dependsOn`, at least two unique fields and a `numeric_profile` destination. Literal nodes support the existing bounded `numeric_profile` and `text_analysis` inputs only. No free-form expression language, URL fetch, output-to-shell conversion, text interpolation, or automatic AI prompt construction exists.

## Operator commands

After normally initializing ELDRITCH in a private local directory:

```sh
cd cores/gleam
node host/cli.mjs mesh workflow preview workflow.json
node host/cli.mjs mesh workflow stage workflow.json STAGE_VERIFIED_RESULT_WORKFLOW
node host/cli.mjs mesh workflow list
node host/cli.mjs mesh workflow inspect analysis-2026
node host/cli.mjs mesh workflow step analysis-2026 STEP_VERIFIED_RESULT_WORKFLOW 4
```

When an authorized existing worker finishes the first job, the operator may invoke the same `step` again to enqueue the now-eligible dependent task. `step` never runs work locally or assigns workers. The existing lease fencing, retries, receipts, worker credentials and deterministic-result verification remain authoritative.

## Durability and safety

- Maximum 8 workflows per coordinator; maximum 16 nodes per workflow; maximum 4 jobs per operator step.
- Every compiled definition and its digest, dispatched idempotency key, job, and audit event remain inside the **same atomic single-host mesh ledger**.
- Repeated stage of an identical workflow is idempotent. Reusing an ID with different content is rejected. Repeating a step after restart cannot relaunch an already dispatched node.
- An expired or incomplete predecessor cannot release a dependent node. `dead` and `cancelled` results block descendants, including transitively.
- Paused/emergency interlocks block staging and stepping. Inspection remains read-only.
- Remaining queue and audit capacities are checked before a multi-node batch begins.
- Hashes are local integrity checks, not signatures against administrators who can rewrite all persistent records. No multi-host coordinator consensus, physical outage failover or actual deployment is claimed.

## Verification

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase17-task-plans.test.mjs host/phase18-result-workflow.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

The existing Phase 16 **single 10,223-line file** remains intact. GitHub PR CI must pass before any deployment or merging of the stacked draft.
