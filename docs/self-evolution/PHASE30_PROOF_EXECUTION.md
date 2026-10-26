# Phase 30 — Real proof-authorized execution with durable receipts

Phase 30 turns ELDRITCH's proof-guided planning into an actual execution
workflow. It chooses a previously accepted generated module, verifies its
eligibility through independently checked backward reasoning, executes that
module on supplied numeric data in the network-disabled read-only Docker
environment, independently verifies the result, and appends a durable
hash-chained decision and execution receipt to the experimental journal.

The supported task is currently `performance-metrics`, with a verified
numeric sum. This is useful for aggregating real development benchmark
readings; it is **not** open-ended natural-language tool selection.

## Commands

From `cores/gleam`, with Docker and the experimental store available:

```sh
printf '[4,8,15,16,23,42]' > /tmp/eldritch-task.json
node host/intelligence-development-cli.mjs execute-proof-task \
  /path/to/store /tmp/eldritch-task.json
node host/intelligence-development-cli.mjs audit-proof-task \
  /path/to/store DECISION_SEQUENCE
```

Expected computed sum for this particular input is `108`. The CLI returns
the actual selected capability ID, result, decision sequence, verification
sequence, evidence indexes, source digest and proof manifest digest.

The audit command verifies the hash-chained historical journal and decision
receipt, then independently recomputes whether the current accepted code
and evidence still authorize the same decision. Historical verification
does not imply that a revoked or replaced module is still authorized.

## Failure conditions

No accepted proof engine, no provable candidate, invalid input, truncated
candidate search, a changed source hash, a failed Docker execution, or a
numerically incorrect generated result prevents a successful execution
receipt. Runtime failures are recorded separately.

The workflow deliberately does not deploy generated modules into production,
grant filesystem write access to generated code, or permit network access
inside generated-code containers.

## Remote verification

GitHub Actions runs an actual numeric task with input `[4,8,15,16,23,42]`,
requires output `108`, checks the five proof-backed facts, and audits the
durable decision and result receipts. The MacBook is not required.
