# Phase 35 — Typed, provenance-bound multi-hop execution dataflow

ELDRITCH's Phase 34 graph edges enforced ordering but did not move data
between tasks. Phase 35 adds actual **verified numeric result propagation**
through durable task graphs. It works with the already accepted generated
numeric aggregation capability and generated backward-chaining proof engine;
the trusted dataflow layer validates all inputs and provenance independently.

## Scope

Each numeric task may specify:

- `values`: a bounded list of literal finite numbers.
- `dependsOn`: earlier task indexes that must complete successfully.
- `inputFrom`: a subset of those explicitly declared dependencies whose
  **verified numeric outputs** will be appended to this task's input.

The task's generated-code input is therefore exactly
`[...values, ...inputFrom.map(index => verifiedParentResult[index])]`.
Input references must point backward, be unique, refer to declared
dependencies, and resolve to a finite number. No arbitrary expressions,
code evaluation, network calls or environment variable interpolation occur.

The system enforces 32 tasks per graph, 256 total input bindings and
4,096 total numeric inputs per resolved task.

## Execution security

1. The DAG scheduler permits dispatch only after all dependencies have
   verified, durable completion records.
2. The trusted input resolver reads parent outputs directly from the
   independently checked experimental journal.
3. The task's reservation records hashes of the fully resolved input and
   parent provenance; the journal retains the original immutable request.
4. The accepted generated capability is executed within the existing
   read-only, network-disabled Docker sandbox and authorized by the
   backward-chaining proof engine.
5. An independent host-side numeric check validates the computed result.
6. The batch auditor reconstructs the derived input and every source binding
   from the persisted journal. It checks the execution receipt's actual
   input SHA256 against that independently reconstructed hash.
7. A failed, blocked or quarantined parent never provides data to a child.

## Concrete example

```json
{
  "key":"phase35-multihop-demo",
  "tasks":[
    {"goal":"performance-metrics","values":[4,8],"dependsOn":[]},
    {"goal":"performance-metrics","values":[5],"dependsOn":[0],"inputFrom":[0]},
    {"goal":"performance-metrics","values":[3],"dependsOn":[0],"inputFrom":[0]},
    {"goal":"performance-metrics","values":[7],"dependsOn":[1,2],"inputFrom":[1,2]},
    {"goal":"performance-metrics","values":[100],"dependsOn":[]}
  ]
}
```

The expected real generated-code results are:

| Task | Resolved numeric input | Expected result |
| --- | --- | ---: |
| 0 | [4,8] | 12 |
| 1 | [5,12] | 17 |
| 2 | [3,12] | 15 |
| 3 | [7,17,15] | 39 |
| 4 | [100] | 100 |

The cloud workflow registers this five-task graph with a fresh
run-scoped idempotency key, executes two tasks, resumes the remaining
tasks and independently audits every generated-code proof receipt and
parent-output dataflow binding.

## Usage

```sh
cd cores/gleam
node host/intelligence-development-cli.mjs batch-register STORE batch.json
node host/intelligence-development-cli.mjs batch-plan STORE phase35-multihop-demo
node host/intelligence-development-cli.mjs batch-run STORE phase35-multihop-demo 2
node host/intelligence-development-cli.mjs batch-run STORE phase35-multihop-demo 5
node host/intelligence-development-cli.mjs batch-audit STORE phase35-multihop-demo
```

## Distinctions and limitations

- `dependsOn` is an execution prerequisite; `inputFrom` explicitly
  opts into numeric data transfer.
- This is **typed numeric dataflow**, not an arbitrary language-model agent.
- The independent resolver and auditor are trusted implementation code,
  while the numeric processor and eligibility prover are accepted
  generated capabilities.
- Failed or interrupted operations are not replayed automatically.
- Multiple machine-wide runners require stronger distributed fencing
  than the local exclusive lock implemented today.
