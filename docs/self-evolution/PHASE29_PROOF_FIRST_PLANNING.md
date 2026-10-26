# Phase 29 — Proof-first capability planning

ELDRITCH can now select a generated executable capability by asking its
independently accepted, Docker-isolated Phase 28 reasoning engine to prove that
the capability is eligible for a concrete development task.

This is **real operational selection**: the telemetry analyzer calls the
proof-first planner and executes only the selected, independently accepted
numeric reducer. No unproved or budget-exhausted candidate is accepted.

## Decision process

1. Load accepted generated capabilities and their verified contracts from the
   persistent experimental journal.
2. Filter candidates to the requested task's contract.
3. Query the generated backward-chaining engine for each bounded candidate.
4. Independently verify each returned proof against actual durable fact records.
5. Rank successful proofs by confidence, proof steps and stable capability ID.
6. Return the chosen capability with a deterministic SHA256 decision manifest.
7. Use that choice to authorize a real numeric telemetry operation, then
   independently cross-check the computed result against the host-side sum.

Supported goal in this phase: `performance-metrics`. This intentionally
limited planner does not claim unrestricted task planning or autonomous goals.
Candidates beyond the configured bound are reported as truncated, not
implicitly verified.

## Usage

```sh
cd cores/gleam
node host/intelligence-development-cli.mjs plan-capability /path/to/experimental-store
node host/intelligence-development-cli.mjs telemetry /path/to/experimental-store
node --test host/intelligence-capability-runtime.test.mjs
```

The remote self-evolution workflow also runs the planner against the actual
persistent experimental store and fails if the selected capability has no
independently verified supporting proof.

## Safety boundaries

Generated source remains hash-verified and executes in a read-only,
network-disabled Docker container. This phase does not merge generated
source into production, accept user-provided executable code, or grant
network/system privileges to generated modules.

The planner refuses to proceed if the accepted proof engine is missing.
Its decision report includes the selected capability, source hashes, source
fact indexes, verification statuses and whether the candidate set was truncated.
