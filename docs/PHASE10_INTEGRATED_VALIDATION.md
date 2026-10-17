# ELDRITCH Phase 10 — Combined Recovery Integration

This isolated branch combines the source changes from the following
independent review candidates, each based on commit `7a812fa`:

- Draft PR #2: explicit, bounded, operator-confirmed recovery of behavior
  subscription dead letters.
- Draft PR #3: atomic, bounded retention of terminal mesh jobs while
  preserving original work specifications, idempotency keys, completion
  receipts and fencing.
- Draft PR #4: lossless, identity-bound, typed-state verified journal
  checkpoints and hot JSONL archival with crash-overlap recovery.

**Source integration here is not a merge of these PRs into the operator's
original branch or `main`.** Shared CLI routes are reconciled manually;
the event subscriber retains the finite filesystem lock-contention retry
introduced in the journal checkpoint branch. The same retry applies to
operator-confirmed replay and does not weaken exclusive locks, dispatch
fencing, emergency stop, or task approval requirements.

## Integrated verification

`host/phase10-integration.test.mjs` is an additional cross-system
regression suite. It uses only disposable directories and proves:

1. A poisoned event enters the original bounded subscriber dead-letter
   ledger after three failed dispatch attempts.
2. Explicit replay keeps immutable event provenance, creates at most the
   matching deterministic behavior task, and requires any configured
   approval before task execution.
3. A worker completes a real local mesh workload; explicit paused
   archival frees its active queue slot while retaining the exact
   deduplication key, work result, worker identity and completion receipt.
4. Journal archival reconstructs the same absolute event sequence,
   with typed Gleam replay equality, and retains subscription offsets
   and previously created tasks.
5. Private backups restore the integrated archival/consumer state
   with no missing identities, fingerprints, or receipt evidence.
6. A separate Node process terminated during a real journal rename
   cannot destroy the event history or the other two ledgers. An
   operator can finalize the interrupted journal archive later.
7. Local CLI inspection routes work together while approved tasks
   remain unexecuted.

The focused suites from each candidate are also included in the full
`node --test host/*.test.mjs` regression run, along with existing
separate-process coordinator/worker and network-failure drills.
The workflow additionally compiles/tests Gleam JavaScript and Erlang,
then verifies the local packaging/release artifact.

Record the precise passing CI run in `docs/SPRINT_PROGRESS.md` only
after the final integration commit is verified.

## Operational scope and limitations

**No production migration is authorized or performed.** The package is
not deployed to Hostinger, no physical Windows worker is contacted,
and tests do not read or write an existing organism's data.

Journal compaction does not delete any historical event: every record
is stored in the bounded journal archive, while the hot JSONL holds
only unarchived records. Typed checkpoints are verified by replaying
the original events. The present architecture cannot safely collapse
all historical events into one summarized Gleam state or supply
multi-host transactional consistency. Future snapshot-only compaction
requires additional typed rehydration and cross-subsystem proofs.

Mesh archival retains at most 16 × 64 terminal jobs, and journal
archival at most 16 × 256 events. Further archival fails closed
when bounded capacity is exhausted. Operator acknowledgement and
the existing safety interlock remain mandatory.

For interactive experiments, configure `ELDRITCH_NATIVE_DATA` to a
new, disposable absolute directory. `journal status` and
`journal plan` intentionally do not create a missing organism.

The three features should undergo independent code and security review
before any release or merge into the long-lived development branch.
