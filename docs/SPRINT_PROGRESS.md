# Integration sprint progress

Branch: `codex/phase10-integration`. Starting commit: `40f8e51`.
Target: 10,000 useful implementation/test lines, subject to verified value.
The target is outstanding; current work does not complete the sprint.

## Dependency-ordered backlog

1. Bound worker transport memory and remove poll listener accumulation.
2. Validate coordinator protocol envelopes and completion acknowledgements.
3. Strengthen failure harness assertions, process cleanup, restart timing,
   completion-response loss, emergency-stop/reconnect and backoff evidence.
4. Validate complete persisted mesh records before any write; detect missing
   durable ledger using an explicit compatibility-safe identity binding.
5. Implement operator-approved audit archival and capacity recovery with
   retained idempotency and fenced receipts, snapshot coverage and doctor checks.
6. Add durable event subscriptions and deterministic behavior delivery receipts
   with replay after interrupted scheduling and bounded retention.
7. Extend sourced memory queries with deterministic temporal/graph reasoning
   and held-out fixtures; integrate bounded actions with behavior rules.
8. Design opt-in transactional storage after establishing supported runtime
   and database requirements; preserve JSON formats and require explicit
   migration, verification and rollback. No implicit live-state migration.
9. Add operational queue-age, retry and capacity diagnostics and integrate
   deterministic resource budgets with scheduling.

## Audit findings

The host uses compiled Gleam policy/state logic and Node filesystem/network
adapters. Mesh is one atomic JSON ledger; safety and other organs use separate
documents. Cross-host transaction guarantees remain absent. Existing failure
drills use separate processes but have timing overrides and limited assertions.
Worker response bodies were fully buffered before enforcing the size limit;
poll sleeps retained abort listeners after every successful timeout. Worker
also accepted missing claim data as idle and missing completion data as success.

## Evidence and continuation

Initial baseline: Gleam JS 21 passed; Node 80 passed. Erlang is unavailable.
Milestone 1: streaming body cap and poll cleanup; focused tests 6 passed.
Milestone 1 commit: `59cecd7`.
Milestone 2: strict claim/lease/completion protocol validation; focused tests
10 passed, full Node suite 88 passed, topology and packaged release passed.
New source/test counts and final full-suite evidence are recorded below after
verification. Existing private organism state is outside this sprint's writes.
Next task after protocol validation: backlog item 3, then item 4. Review the
failure harness before adding any more infrastructure acceptance claims.

Milestone 2 commit: `7d17f5d`.
Milestone 3 strengthens the existing failure drill: expected worker failures
must exit with code 2, output is bounded, recovered lease ID/fence are compared
directly, stale completion uses a correct result and must fail specifically
for its receipt, restart must preserve the receipt and use a new PID, and the
dead-letter probe must explicitly report idle with attempts unchanged.
Standalone strengthened failure drill passed.

Milestone 3 commit: `4c039be`.
Milestone 4: persisted mesh record integrity is checked on every ledger load:
identity/provenance fingerprints, lease ownership/fences/timestamps, receipt
consistency and finished-result verification. Corruption regression confirms
rejected writes preserve the original bytes. Full Node suite: 89 passed;
topology and package/release verification passed. Gleam JS: 21 passed at baseline
(no Gleam source changed). Erlang tests not run; runtime absent locally.

Current increment: approximately 283 added implementation/test lines (including
integration edits), plus progress/runbook documentation; about 30 removed lines.
The 10,000-line objective and the larger backlog remain incomplete.

Exact continuation: finish item 3 with completion-response loss, emergency-stop
reconnect and explicit backoff timing assertions; improve child process cleanup
on startup/spawn failures. Item 4 still needs a compatibility-safe missing-ledger
binding and more persisted-record corruption cases. Then design item 5 archival
before implementing event delivery. Keep all tests in temporary directories.

Real Hostinger, external HTTPS, physical Windows worker and power-loss recovery
remain unverified. No deployment or remote infrastructure work is authorized.

## Resume from 0234628

Baseline rerun: Gleam JavaScript 21 passed, Node 89 passed.
Milestone 5: worker retries ambiguous completion transport failures once after
100ms using the exact receipt/result; HTTP/interlock/schema errors are not
retried. Separate-process proxy drill drops a committed completion response
and proves duplicate acknowledgement with one job attempt. Standalone drill
passed. Retry requests do not survive a worker process crash; durable worker
outbox remains future work.

Milestone 5 commit: `aa84c3b`.
Milestone 6: ledger persistence binds `meshRequired` to identity after the
ledger write succeeds; missing bound ledgers fail closed instead of resetting.
Legacy identities remain readable and bind on the next successful mutation.
Focused mesh/integrity/protocol suite: 15 passed. Identity bytes are preserved
on rejected recovery attempts; corrupt JSON is rejected. No live state changed.

Milestone 6 commit: `85652d6`.
Milestone 7: exact expiry/backoff boundaries (10 mesh tests passed) and real
process emergency reconnect, blocked completion, resume fencing and new-worker
recovery (standalone network drill passed). The original stop receipt never
becomes valid after resume.

Milestone 7 commit: `5263710`.
Milestone 8: explicit paused mesh audit archival, capped at 16 retained archives
within the atomic ledger, hash/anchor verification, unchanged job/idempotency
records, and backup/recovery regression. Focused archival test passed. Full
suite verification follows. Resilience audit archival is still outstanding;
the mesh implementation does not clear or bypass that safety audit capacity.

Continuation: add archival capacity/crash regression coverage and read-only
archive inspection; then resilience audit archival with emergency-slot and
recovery invariants. Missing-ledger binding is implemented. Completion retry
is bounded but in-memory; a durable worker outbox requires explicit storage
design. Event delivery, temporal reasoning and transactional backend remain
pending. No external infrastructure has been accessed.

Final verification for milestone 8: Node 92 passed, Gleam JavaScript 21
passed, topology drill passed, package/release verification passed. Erlang
runtime unavailable locally. Approximate cumulative implementation/test
additions since sprint base `40f8e51`: 500 lines; the 10,000-line target remains
outstanding. No dependency installations, live-state mutations or deployments.

## Resume after 7f6a726

Milestone 9 adds full 2048-entry mesh audit capacity recovery, the 16-archive
limit with rejected-write byte preservation, and separate Node process SIGKILL
immediately before/after the real atomic rename. These process tests verify
that the old or new generation is readable; they do not prove physical disk
power-loss durability. Crash instrumentation exists only in the test child.
Milestone 9 commit: `f57de92`; archive suite 4 passed.
Milestone 10: bounded read-only `mesh archives [NUMBER]` inspection verifies
all retained chains and requires historical/active archive anchors. Inspection
does not mutate bytes; invalid archive numbers and limits fail. Archive suite
4 passed. Existing archival formats remain readable.
Milestone 10 commit: `a483a89`.
Milestone 11: resilience audit archival retains emergency/paused mode and
monotonic total revision, verifies bounded retained history and archive anchor,
and frees active audit slots while preserving the reserved emergency slot.
CLI: `ops archive-audit ARCHIVE_RESILIENCE_AUDIT`, `ops archives`.
Regression covers explicit acknowledgement, backup recovery, manual resume,
multiple archives and fail-closed corruption. No live state migrated.
Milestone 11 commit: `85331e4`; resilience suite 10 passed.
Milestone 12: explicit `delivery run [LIMIT]` captures journal events into an
identity-bound persistent outbox and acknowledges idempotent mesh submissions.
Replay after submit/ack interruption does not duplicate jobs. Backup includes
the outbox; emergency blocks capture and acknowledgement. Focused test passed.
This initial consumer delivers bounded event metadata to text-analysis jobs;
capacity is 256 retained deliveries, with no automatic deletion or archival.
Milestone 12 commit: `355366f`.
Milestone 13: opt-in absolute `ELDRITCH_WORKER_DATA` stores one validated
completion before send, bound to coordinator URL/worker ID without credentials.
Restart replays pending completion before claiming new work; acknowledgement
clears it atomically. Transport/denial failures retain it. Separate real worker
SIGKILL before and after HTTP commit recovers with one assignment and one
completion counter. Focused worker protocol/crash tests: 6 passed.
Milestone 13 commit: `b6bddd7`.
Milestone 14: real event-delivery child SIGKILL before/after acknowledgement
rename, replay with one mesh job, plus delayed completion response before
worker death. Doctor now checks the event outbox. The full suite exposed a
legacy harness race: `status()` attempted a write lock during coordinator
heartbeat. Replaced its identity assertions with `readIdentity()`; lock
enforcement remains unchanged. Full suite then passed 101 tests; topology and
package verification passed. Focused event/mesh health checks: 14 passed.
Milestone 14 commit: `70535ea`.
Milestone 15: authenticated mesh status now reports ready jobs, delayed retries,
oldest pending age, retry counts and remaining queue/audit/archive capacity.
Only aggregate metadata is exposed. Focused queue diagnostics tests passed.
Milestone 15 commit: `fe6fdf7`.

Milestone 16 adds worker SIGKILL at local receipt rename before/after commit;
restart recovers either the existing live lease or the persisted result. All
four worker crash cases pass. Final Node suite: 104 passed; topology and
package/release verification passed. Gleam JavaScript baseline: 21 passed
(no Gleam source changed). Erlang runtime unavailable locally.

Milestone 17: actual child-process SIGKILL before and after resilience archive
rename preserves emergency mode, revision and readable old/new generations.
Sixteen-archive capacity rejection preserves exact bytes. Focused suite: 4 passed.
Crash evidence is process termination, not physical power-loss certification.

Milestone 17 commit: `4863c37`.
Milestone 18: identity-bound delivery checkpoints archive acknowledged prefixes
atomically, verify historical event content and contiguous replay, and apply
backpressure without dropping journal events. Legacy outboxes remain readable.
CLI: `delivery archive ARCHIVE_EVENT_DELIVERIES`, `delivery archives`.
Full Node suite: 109 passed; topology drill passed; Gleam JavaScript: 21 passed.
The journal itself is never pruned. Archives retain at most 16 x 256 records;
mesh job retention remains a separate capacity limit requiring future work.

Exact cumulative source/test additions and deletions relative to `40f8e51`
(documentation excluded):

| Milestone commit | Added | Deleted |
| --- | ---: | ---: |
| `4863c37` | 1101 | 47 |
| `c309873` | 1193 | 47 |
| `05f51fd` | 1374 | 48 |
| `a492e49` | 1584 | 50 |
| `3aabbf8` | 1771 | 51 |

Counts use `git diff 40f8e51 COMMIT --numstat -- cores/gleam`, summing both
columns. These are cumulative diff additions, not inflated gross edit counts.
The 10,000-line target is incomplete.

Milestone 18 commit: `c309873`.
Milestone 19: scoped authenticated read-only receipt reconciliation, explicit
worker resolution, bounded hash-chained resolution evidence. Active/unknown
receipts cannot be discarded, stale results remain fenced, stopped inspection
cannot resume work. Exact expiration/reassignment and fresh-process recovery,
HTTP authorization and accepted-receipt read-only tests pass (3 new tests).
Milestone 19 commit: `05f51fd`; full Node suite 112 passed.
Milestone 20: persistent behavior consumer with explicit local-operator CLI,
durable offsets, content fingerprints, fenced dispatch leases, acknowledgement,
bounded retry/backoff/dead letters and capacity backpressure. Planning one event
at a time preserves approvals and idempotent task keys; task-capacity exhaustion
now rejects atomically instead of silently admitting a partial dependency set.
Backup and doctor integration included. Focused behavior/consumer suite: 7 passed.
Separate child SIGKILL before/after ack commit preserves one planned task.
Milestone 20 commit: `a492e49`; full Node suite 116 passed.
Milestone 21: persistent deterministic memory indexing, conjunctive retrieval,
provenance-aware observed-revision relationships and timestamp-bound behavior
summary context. Full projection verification rejects stale/corrupted indexes;
missing index preserves legacy behavior. Backup/CLI/doctor integrated. Focused
memory/behavior suite: 5 passed; full Node regression: 118 passed.
Milestone 21 commit: `3aabbf8`.
Milestone 22: partial temporary-file writes terminated by SIGKILL for resilience
and event archival, event checkpoint crash recovery before/after rename, memory
index generation SIGKILL, competing real consumer processes, and overflow-safe
dispatch timestamps. Focused archival suite: 13 passed; memory crash suite:
4 passed. Competing-process consumer suite: 5 passed. A full regression run
exposed heartbeat lock contention in the network drill's direct fixture sweep;
bounded retries now handle only the exact pre-write lock-contention error.
Runtime locking is unchanged. Cumulative added/deleted source and test lines:
**1905 / 57** (net 1848), documentation excluded.

Final verification for milestone 22:

- `gleam build --target javascript`: passed.
- `gleam test --target javascript`: 21 passed.
- `node --test host/*.test.mjs`: 125 passed, 0 failed after the harness fix.
- `node scripts/validate-topology.mjs`: passed, separate coordinator/worker processes.
- `node scripts/validate-network-failures.mjs`: passed twice after the fix;
  dropped claims/completions, stale fencing, emergency reconnect, restart and
  three-attempt dead-letter behavior verified over actual loopback HTTP.
- `node scripts/prepare-hostinger.mjs` and local release verification: passed,
  210 packaged files, content hash
  `f47095506f987b824a3cc6550c3357e8e8e4f70d7b00abe156d63c9a7bfabe60`.
- `git diff --check`: passed. Erlang runtime absent; Erlang tests not run.

The package manifest reports source commit `unrecorded` and is unsigned: this
is local integrity evidence only, not release provenance or deployment proof.
No production data, infrastructure, models or physical workers were modified.

Exact continuation: start after the milestone-22 commit (`git log -1` for its
hash). First test subscriber dead-letter capacity and recovery after a third
dispatch crash; retain the distinction between unacknowledged and unprocessed.
Add reviewed dead-letter replay/inspection without bypassing task approval.
Then address mesh terminal-job retention while retaining idempotency keys and
completion receipts, so delivery archival can support workloads beyond the
256-job lifetime cap. Design actual journal segment/checkpoint retention with
typed-state replay equivalence and backup recovery before deleting any history.
Expand memory retrieval held-out fixtures, traversal and incremental indexing;
current full-projection verification favors correctness over performance.
Transactional multi-host storage remains pending provider/runtime design and
explicit migration gates. No user approval is needed for disposable local tests.

Operational limits: delivery is explicit with fixed mesh and behavior consumers;
mesh outbox retains 256 active records plus at most 16 archives. Journal history
is unchanged and not compacted. Worker persistence is opt-in. Rejected receipts
remain pending until explicit authenticated resolution; no automatic discard or
remote resume. Worker resolution history caps at 64; subscription dead letters
cap at 64. Memory indexes are opt-in and explicitly rebuilt after new records.
See `docs/PHASE10_RECOVERY.md` for commands, proof boundaries and recovery limits.
All work used isolated state; no production writes or deployment occurred.


## Milestone 25 — Lossless journal checkpoints and hot-file compaction

**Base:** published `codex/phase10-integration` at `7a812fa`.  
**Review branch:** `assistant/phase10-journal-checkpoints` (draft PR #4).
This is independent from the earlier dead-letter and mesh-job archive PRs;
it is not a merge to `main` or a modification to live state.

Implemented:
- Identity-bound, bounded `chronicle-archive.json` segments with
  contiguous absolute sequence IDs, complete original event records,
  chain digests, typed Gleam prefix-state checkpoints and replay high-water
  fingerprints for the remaining hot suffix.
- `readJournal` transparently merges verified archive history and hot JSONL.
  Subscribers, behavioral planning, event delivery, identity replay and
  idempotency continue to see exactly the same logical event stream.
- Explicit local CLI: `journal status`, read-only
  `journal plan [COUNT]` and pause-only
  `journal archive ARCHIVE_ELDRITCH_JOURNAL [COUNT]`.
- Archive-first / bind-identity-second / hot-trim-last commit ordering.
  Recovery tolerates identical prefix overlap after SIGKILL and refuses
  missing or altered archive data, truncated unarchived tails and
  missing hot journals for previously initialized identities.
- Existing backup snapshot, independent typed verification, restore
  rehearsal, runtime doctor, release packaging and CLI updated.
- Maximum 16 segments of up to 256 original events each and an archive
  limit of 16 MiB. Event history is **not deleted**; full replay remains
  authoritative and normal logical sequence IDs remain global.
- A finite retry for exactly the known transient, nonconsequential
  filesystem lock-busy error prevents competing subscription dispatchers
  from consuming handler failure attempts under routine contention.
  The underlying exclusive filesystem lock and safety gates are unchanged.

**CI verification:** GitHub Actions run `39033995790` passed both
Gleam JavaScript and Erlang jobs. Node regression suite: **141 passed,
0 failed**. Separate-process topology, network failure and Hostinger
packaging/release checks passed within that workflow. New tests cover
all main atomic rename crash stages, typed state equivalence,
retained-tail data-loss rejection, archive corruption/symlinks,
backup recovery, cross-consumer offsets and no-op CLI safety.
No live Hostinger or physical Mac mini test has been performed.

**Diff versus 7a812fa:** 621 added / 20 deleted implementation/test
lines; documentation added separately. This remains **unmerged** and
must not be counted as already incorporated into the published
Phase 10 branch's 1,905 source/test additions.

**Operator runbook:** `docs/PHASE10_JOURNAL_CHECKPOINTS.md`.

**Next:** independent review of draft PR #4 alongside PRs #2–3;
then test all three together in a fresh integration branch.
Future true snapshot-only compaction would require a compatible typed
state rehydration API, segmented journal indexes, and verified
cross-subsystem replay equivalence before any historic event deletion.
Transactional multi-host persistence and real-world hardware/provider
restart testing remain pending.


## Milestone 26 — Cross-system recovery integration

**Integration branch:** `assistant/phase10-integrated-recovery` (draft PR #5).
**Base:** published `codex/phase10-integration` commit `7a812fa`.
PR #5 composes three **previously independent** candidates into one
testable review branch, without merging or modifying `main`, production
infrastructure, the user's current worktree, or the original Phase 10 branch.

Combined modules:
- PR #2 — local operator-confirmed behavior dead-letter replay;
  bounded attempt/lease metadata, original event provenance retained.
- PR #3 — pause-only terminal mesh-job archives preserving full
  idempotency, result, worker receipt, lease fence and source provenance.
- PR #4 — bounded lossless journal checkpointing; absolute original
  sequences, hash-chain and typed-state replay verification, crash-safe
  atomic archive-before-hot-trim order, verified backups/restore.

Cross-component conflicts were resolved explicitly rather than applying
file overwrites: the event subscriber retains the journal branch's
finite lock-contention retry during both normal dispatch and explicit
dead-letter recovery; the CLI offers all three operator command families.
The recovery and retention runbook sections are preserved together.

The new `host/phase10-integration.test.mjs` includes **four**
end-to-end cases:
1. Failed event is dead-lettered, manually replayed and scheduled for
   approval without execution. A completed mesh job is archived, and
   the journal is compacted; replayed identity, provenance, offsets
   and completion receipts remain consistent in the verified backup.
2. An event originally dead-lettered is recovered only after the
   journal containing its original event is compacted.
3. A child process dies during the journal's atomic hot-file rename
   while the other two persisted ledgers are populated; restart
   maintains original event content, worker receipts, failed-event
   evidence, and allows explicit finalization.
4. The combined CLI exposes all three status/inspection routes
   without executing human-approval-gated tasks.

**GitHub Actions verification:** run `39039950673` passed both Gleam
JavaScript and Erlang jobs. Full Node runtime suite: **159 tests passed,
0 failed**. Existing separate-process topology/network-failure drills,
packaging and release-integrity steps also passed in CI.

**Diff relative to published 7a812fa:**
1,396 added / 28 deleted implementation and test lines
(1,368 net); documentation excluded. The original sprint baseline
remains ~1,905 source/test additions on the published branch.
These integrated changes are *not yet merged*, so do not count them
as already present on that original branch.

**Limitations:** single-host file-backed coordination, lossless
journal archives still bounded at 16 × 256 events, and terminal
mesh-job archives at 16 × 64 records. Typed-state proof uses complete
history replay rather than state rehydration. Real Hostinger persistence,
physical Windows worker integration, physical power-loss survival and
multi-host transactional storage remain unverified. No real data or
infrastructure was contacted.

**Next:** independent review of PR #5 and a fresh disposable fixture
at the operator's pinned Node/Gleam toolchains before considering
integration into the long-lived development branch. Investigate
archive-boundary/size growth, index traversal performance, immutable
snapshot-only state rehydration, and hosting provider persistence proof
with explicit migration gates. Do not destructively delete history.


## Milestone 27 — Single-pass journal archive validation

**Review branch:** `assistant/phase10-archive-scan-scaling` (draft PR #6),
based on `assistant/phase10-integrated-recovery` at `d337098`.
No merge into `main`, `codex/phase10-integration` or the user's
current worktree. No real persistent state, Hostinger service or
Windows worker was accessed.

Delivered:
- Verified each historical journal `replayAnchor` SHA-256 against
  exactly one incremental JSON-prefix hash stream. `hash.copy()`
  tests closed array prefixes without restarting the digest for
  each previous segment; multiple equal high-water event counts
  remain valid.
- Reject archives whose high-water counts move backwards even when
  a writer recalculates local hash-chain fields.
- Verify all typed Gleam archive checkpoints in one forward
  `apply_event` traversal. Prefix proofs and final state hash use
  the same deterministic transition semantics as before.
- Reuse one verified state inspection in read-only compaction
  planning and archive preflight, reducing redundant full-history
  reads/replays.
- Report `archiveBytes`, `archiveByteCapacity`,
  `archiveSlotsRemaining` and `replayTransitionsVerified`
  without exposing private event contents.
- Four new tests: all sixteen archive slots, later appended events
  and independent restore drill, out-of-order anchor tampering,
  repeated non-mutating planning/inspection.

**Verification:** GitHub Actions `39041169140` passed both
JavaScript and Erlang jobs. **163 Node tests passed, zero failed**.
The JavaScript CI includes existing topology/network-failure tests
and local release/package verification. The user independently ran
the four milestone-26 integration tests on macOS successfully
before this performance change; milestone-27 tests have not yet
been run on that Mac.

**Diff relative to integrated branch:** 193 added / 29 removed
implementation-and-test lines (164 net); 72 documentation lines.
Full historical event storage and typed replay remain intact.
No manifest/schema changes, destructive compaction or migrations.

**Next:** independent PR #6 review; test on the user's macOS
worktree; profile large journal reads against independently
grounded latency budgets. Advance to typed state rehydration only
behind a separate, explicitly approved data migration gate.
Archive sizes remain finite: 16 × 256 original events, 16 MiB.
No proof of physical power-loss durability or multi-host
transactional consistency is claimed.


## Milestone 28 — Typed Gleam state restoration from verified checkpoints

**Review branch:** `assistant/phase10-typed-checkpoint-hydration`
(draft PR #7), based on `assistant/phase10-archive-scan-scaling`
at `44d2abc`. No change to `main`, the long-lived Phase 10 branch,
the user's worktrees, Hostinger or any real organism identity/data.

Implemented:
- Pure typed Gleam rehydration constructor and stable typed-result
  adapters for all organism state fields and legal phases, with bounds
  and generation/discoveries invariants.
- A versioned optional 16-KiB-bounded `organism-checkpoint.json` with
  identity binding, exact historical event-prefix digest, typed state
  and proof hash. Snapshot creation requires the trusted local CLI,
  explicit `paused` state and an acknowledgement; emergency and
  running states block the mutation.
- `runtime.replay`, `status`, and heartbeat `tick` use the
  checkpoint after validating the exact source event prefix, then
  apply only subsequent Gleam events. No checkpoint falls back to
  unchanged full replay. Corrupt *present* checkpoint fails closed.
- Compaction of the hot journal and relocation of events to the
  lossless archive do not invalidate the event-bound state checkpoint.
- New checkpoints are atomically persisted under existing exclusive
  filesystem locking and are independently compared against full
  deterministic replay before success.
- Backup creation includes typed snapshot evidence; backup
  verification, isolated restore drill, and critical subsystem doctor
  recompute the full history and compare the entire typed state.
- `checkpoint status`, `checkpoint verify`, and explicit
  `checkpoint create CREATE_TYPED_ORGANISM_CHECKPOINT`.
  Read-only CLI inspection does not initialize missing identities.
- Core `checkpoint_semantics_version()` is persisted and checked:
  incompatible future state transition semantics cannot silently
  hydrate an older version.

**CI verification:** `39043015074` passed Gleam JavaScript and Erlang
jobs. **173 Node tests passed, zero failed**, along with existing
topology/network failure and packaging/release checks. Nine additional
Node tests and two Gleam test functions cover typed round trips,
quarantine, suffix-only replay, archive/identity compatibility, backup
restore, forged checksums/version mismatches, emergency stop,
missing/symlinked checkpoints, and actual child SIGKILL before/after
atomic checkpoint replacement. Earlier failing CI runs uncovered and
fixed JS-specific Gleam Result interop issues; final CI passed.

**Diff from 44d2abc:** 535 added / 15 removed implementation and test
lines (520 net), plus 111 runbook lines. Unmerged candidate only;
not included in the published Phase 10 branch line counts.

**User-facing limitation:** event history is **never deleted or
skipped during journal integrity reads**. Only the typed Gleam
transition workload is reduced to the suffix after the checkpoint.
No constant-time startup, history-free restore, power-loss durability,
distributed consensus or live physical-worker recovery is claimed.

**Next:** user/local Mac verification of the new 9-test host suite;
independent review of draft PR #7 and its parent PR #6, with specific
attention to schema/version compatibility and benchmarked memory/IO.
If all approved, stage reviewed integration into the long-lived
branch without destructive migrations. Future truly history-free
checkpoints require durable cross-subsystem state snapshots and
independently verifiable retired-history proofs.


## Milestone 29 — Verified in-lock snapshots and measured replay/startup costs

**Review branch:** `assistant/phase10-replay-performance` (draft PR #8),
based on `assistant/phase10-typed-checkpoint-hydration` at
`637ce35`. Separate from `main` and `codex/phase10-integration`.

Delivered:
- Durable signal appends retain the existing independent
  `appendJournal()` full-history integrity and absolute sequence
  check. The caller reuses its already verified event array to
  project post-write status under the same exclusive lock; events
  are added to the in-memory copy **only after persistence succeeds**.
- Heartbeat ticks similarly avoid redundant whole-history rescans
  after a recovery emission and before final status. Unscheduled
  ticks perform a single journal read and preserve current rhythms.
- Typed checkpoint inspection validates/hashes its stored event
  prefix once per inspection rather than invoking `hydrateReplay`
  and repeating the entire document validation. Explicit full
  replay proof remains an independent safety gate.
- Seven new Node tests instrument `readFileSync` from an isolated
  subprocess and prove actual hot-file reads: new signals 2,
  duplicates 1, unscheduled ticks 1, scheduled ticks 2, and
  recover+tick 3. They also assert idempotency, full projected
  event counts, unchanged corruption rejection, and offline
  benchmark bounds.
- `host/replay-benchmark.mjs` uses bounded 1–8192 synthetic
  records in a newly allocated temporary organism. It prints
  median/p95 warm journal validation, full Gleam replay, typed
  hydration, projected status, and fresh Node process startup
  for both replay modes. No real data path, network or external
  deployment is used. CI collects observational measurements.

**CI verification:** run `39044584118` passed JavaScript and Erlang
jobs, **180 Node tests passed, 0 failed**, plus the existing
packaging, network failure and topology checks. Earlier run
`39044330554` had an intermittent coordinator restart/network
failure drill while the new read-count tests passed; the final
unmodified runtime/harness drill subsequently passed.
No runtime integrity gate, lease duration or failure injection
was weakened to resolve that flake.

**2,048-event, five-sample CI benchmark example (medians):**
complete journal validation 4.298 ms; full typed transitions
1.324 ms; checkpoint hydration 1.177 ms; full fresh-process
replay 63.337 ms; checkpoint fresh-process replay 56.463 ms.
Those are *one runner's observational values*, not promised
speedups. The fixture's checkpoint covers all 2,048 records;
there are no suffix events in this upper-bound checkpoint case.
See `docs/PHASE10_REPLAY_PERFORMANCE.md`.

**Diff relative to 637ce35:** 319 added / 22 removed
implementation/test lines (297 net), plus 3 CI-workflow lines
and documentation. All remain **unmerged**, so do not count
these lines as landed in `codex/phase10-integration`.

**Next:** Mac/Node 26 replication of the offline benchmark;
independent PR #8 review of in-memory projection consistency and
the existing append fence. Profile large (>8k) event fixtures
before pursuing streaming digest indexes or reducing authoritative
history reads; such changes must preserve crash-overlap, archive
chains, typed checkpoint compatibility, duplicate rejection and
identity-bound emergency-stop behavior. No destructive
compaction, deployment, history deletion or physical host
tests are authorized.


## Milestone 30 — Bounded selective journal range index

**Review branch:** `assistant/phase10-journal-range-index`,
draft PR #9, based on the tested milestone-29 branch
`assistant/phase10-replay-performance` at `0343c67`.
No change to `main`, long-lived `codex/phase10-integration`,
the user's worktree, physical worker, Hostinger or live organism.

Implemented:
- Optional private 2-MiB-bounded `chronicle-range-index.json`
  for **read-only, physical hot-log ranges** (1–200 events).
  Contiguous chunks hold up to 64 events or 1 MiB. The manifest
  contains an identity/archive-head binding, a full hot-file SHA-256,
  a complete bounded chunk-offset/hash table, and a checksummed
  index generation.
- `journal-index build BUILD_JOURNAL_RANGE_INDEX` requires
  explicit operator pause and existing exclusive file lock. It
  first validates the entire authoritative `readJournal()` stream,
  then atomically writes a rebuildable index. An interrupted archive
  overlap must be finalized before indexing.
- `journal-index status` reports missing/stale state without
  mutating or initializing an organism. `journal-index range START
  [LIMIT]` verifies the archive identity/head and source file
  signature, selectively reads and hashes the requested physical
  chunks, validates event sequence and bounds, and returns
  `fullHistoryVerified:false` explicitly.
- `journal-index verify` independently validates the entire
  source journal and compares all byte offsets, chunks and hashes.
  Ordinary appends/compaction invalidate the optional index until
  explicit paused rebuild. Missing/corrupt/stale sidecars cannot
  authorize indexed reads; authoritative replay/append are unaffected.
- Index is *not* backed up as source history: it is rebuildable and
  its inode/time signature is intentionally not portable.
  Runtime replay, subscriptions, workers, emergency stop, approvals,
  journal append fencing and backup restore continue to use the
  fully verified authoritative event store.
- 12 isolated core regressions check cross-chunk sequences,
  archived source boundaries, append/compaction invalidation,
  corrupted source archive, spoofed index metadata/chunk bytes,
  malformed manifests, missing/symlinked files, backup exclusion,
  CLI read-only safety, SIGKILL immediately before/after atomic
  index rename. One additional test verifies the safe offline
  200–8,192-event index-vs-full benchmark.

**CI evidence:** GitHub Actions `39054415305` passed both Gleam
JavaScript and Erlang, with **193 Node tests passed, 0 failed**.
Existing separate-process topology/network failure and managed
hosting packaging drills remain in that matrix.

**Benchmark (single 2,048-event disposable fixture, five samples):**
full authoritative `readJournal().slice(-100)` median 4.187 ms;
100-event bounded indexed range median 0.384 ms; explicit full
index/history audit median 17.057 ms. These procedures intentionally
have **different integrity scope**. No speed ratio should be used
to justify replacing full validation in safety-critical operations.
The benchmark uses a warm CI runner and not real host storage or data.

**Diff relative to milestone-29 branch `0343c67`:** 708
implementation/test source additions (includes the benchmarking
module, local CLI and 13 regressions), plus three CI-workflow lines
and documentation. This is a standalone **unmerged** proposal,
not part of the published original Phase 10 cumulative line count.

**Operator documentation:**
`docs/PHASE10_JOURNAL_RANGE_INDEX.md`.
The sole approved use of indexed access is read-only source
inspection; indexed reads do NOT attest untouched unrelated
history and are not authenticated against a privileged attacker
who can rewrite all on-disk evidence.

**Next:** Mac verification of PR #9 using disposable fixtures;
independent review of cross-platform fsync/read portability,
metadata staleness and indexed chunk validation. Consider more
durable indexed archive locators or streaming full-audit checkpoints
only if they preserve the existing proof model. Do not delete
original history or bypass `readJournal()` for sensitive writes.


## Milestone 31 — Verified archived-range locators and mixed history

**Review branch:** `assistant/phase10-archived-range-locators`,
draft PR #10, based on `assistant/phase10-journal-range-index`
at `484b07b`. The long-lived Phase 10 branch, stable `main`,
the user's active Mac worktrees and all production infrastructure
remain unchanged.

Delivered:
- Schema 2 of the optional, rebuildable `chronicle-range-index.json`
  records bounded logical locators for every archived segment:
  original absolute sequence boundaries, segment chain digest,
  per-segment event SHA-256, original archive head/count and
  archive file signature, alongside existing physical hot-journal
  chunk offsets and checksums. Legacy schema 1 indexes remain
  valid for hot-only lookup until explicitly rebuilt while paused.
- `journal-index archive-range START [1–200]` reads archived-only
  history, validating the **entire original archive manifest**
  and checking matching locators/segment digests before selecting
  requested events. It never silently includes hot records.
- `journal-index logical-range START [1–200]` supports archive-only,
  hot-only and boundary-spanning queries, using archive source
  verification and existing selected physical hot-chunk SHA checks.
  Original absolute event sequence IDs and content are preserved.
- Both range operations report `fullHistoryVerified:false` and
  `typedReplayVerified:false`. Archive manifest verification
  does **not** replace authoritative `readJournal()` high-water
  verification, full journal validation, or Gleam state replay.
- New appends and archive compactions make the optional index
  stale until a fresh explicit paused rebuild. Bad/stale/missing
  sidecars refuse indexed access but never interrupt authoritative
  history processing, runtime worker fencing, subscriptions,
  emergency stop, idempotency or private backup/restore.
- The existing `journal-index verify` performs full original
  authoritative history validation and now crosschecks all archived
  locator content. The index remains excluded from portable,
  manifest-verified backups and is fully regenerable.

**Regression proof:** 15 new isolated Node tests cover archived
segment crossing, mixed hot/archived boundaries, an independent
full audit, append/compaction invalidation, forged/recalculated
sidecar digests, archive corruption, strict index bounds,
schema 1 compatibility, archive-free history, backup exclusion,
live local CLI read-only requests and actual child SIGKILL before/
after index rename.

**GitHub Actions:** run `39056294323` passed Gleam JavaScript
and Erlang, with **208 Node tests passing, 0 failed**. The
workflow also runs existing separate-process topology, network
failure and local release/packaging tests. No physical worker
or actual hosting environment was contacted.

**Diff versus 484b07b:** 449 added / 5 deleted implementation/
test lines (444 net), plus operator documentation. This candidate
remains **unmerged**, not part of the published long-lived
`codex/phase10-integration` line count.

**Known limit and honest performance boundary:** archive history
still lives in one bounded 16 MiB JSON manifest, so archived
lookup validates and parses all archived segments before selecting
a range. This is *logical* indexed access, not constant-time
physical archive seeking. Full authoritative history verification
is still mandatory for sensitive operations; local checksums
cannot defeat an attacker who can consistently forge every
on-disk source. There is no destructive compaction, host deployment,
physical power-loss attestation, or multi-host transactional state.

**Next:** independently review draft PR #10 and run the
new `journal-archived-range.test.mjs` on macOS. If faster
archived lookups become essential, design a physically segmented
immutable archive format with external/rooted commitments, a
non-destructive migration and verified backup/restore before
changing on-disk authority. Never replace original records
with an unverified summarized index.


## Milestone 32 — Non-destructive immutable physical archive segment copies

**Review branch:** `assistant/phase10-physical-archive-sidecar`,
draft PR #11, based on `assistant/phase10-archived-range-locators`
at `cbfbd69`. The original long-lived
`codex/phase10-integration`, stable `main`, Mac worktrees, and
production Hostinger/worker state are untouched.

Delivered:
- A separate, optional `chronicle-segments/` directory holds
  content-addressed, application-immutable physical copies of
  the original ≤16 fully verified archive segments. The original
  `chronicle-archive.json` and hot JSONL remain authoritative,
  unchanged and fully preserved.
- Each original segment copy contains the original absolute
  event sequence IDs, records, replay anchor, typed Gleam proof,
  preceding digest and segment digest. Files are created under
  a trusted paused-only exclusive lock and committed via an
  **exclusive hard link**: existing content-addressed segment paths
  are verified and reused, never silently overwritten.
- Commit-last `catalog.json` binds the original archive identity,
  whole-source SHA-256, metadata/source generation and bounded
  per-file hash/range table. The catalog is atomically written
  only after all segment files pass SHA/content checks.
  File count, segment sizes, catalog size and maximum range are
  bounded.
- `journal-segments status` provides read-only catalog/source
  metadata inspection; `journal-segments range START [1–200]`
  reads/validates only requested physical segment files (not
  the original monolithic source or unrelated hot journal).
  It explicitly reports `fullHistoryVerified:false`,
  `sourceArchiveFullyRead:false` and `typedReplayVerified:false`.
- `journal-segments verify` independently performs the **full**
  original event/journal integrity verification and typed Gleam
  checkpoint replay, comparing every source segment and physical
  file byte-for-byte as parsed records.
- `journal-segments build BUILD_PHYSICAL_ARCHIVE_SEGMENTS`
  requires an explicit pause and acknowledgement. Archive growth
  invalidates the catalog until a fresh verified build; old valid
  copies are safely reused. Ordinary hot-only appends leave
  immutable archived data untouched.
- The entire derived directory remains excluded from portable
  manifest-verified backups and restoration; the original
  authoritative journal/event history is always preserved.
- Interrupted segment-link and catalog-rename commit windows
  are recoverable without deleting or rewriting the original
  journal. A known atomic catalog `.tmp` filename is now
  explicitly permitted as bounded crash residue while all
  unexpected paths still fail closed.

**Regression proof:** 15 new physical segment tests plus a
bounded benchmark regression exercise materialization/reuse,
cross-segment selective reads, source-file read interception,
archive growth and hot appends, corrupted and symlinked copies,
tampered catalog bounds, empty archives, read-only CLI,
snapshot verification/restore, and actual child SIGKILL before/
after the file-link and catalog-rename commits.

**GitHub Actions:** run `39096128233` passed both Gleam JS and
Erlang, with **224 Node tests passing, 0 failed**, along with
existing network-failure, coordinator topology and managed
hosting release-packaging checks. Earlier failed runs detected
a legitimate orphaned catalog-temp-file recovery bug; the
bounded allowlist was corrected and the final test run passed.

**Source/test diff from cbfbd69:** 838 added, zero deleted
implementation/test lines, plus three workflow lines and
operator documentation. These changes remain **unmerged**.

**Scoped performance evidence:** disposable 1,024-event, four-
segment CI fixture (3 samples) measured monolithic logical
archive lookup median 5.358 ms versus physical selective
segment lookup 0.733 ms. Full authoritative journal validation
median was 2.703 ms. The lookup paths have **different
verification scopes**, so the observed numbers must not
justify substituting fast reads for safety-critical ones.
Warm CI measurements do not prove hardware cold-start performance.

**Security/operational limits:** 16 authoritative archive
segments (each at most 256 original events), 16 MiB bounded
source file, ≤128 KiB derived catalog and ≤64 derived files.
Application-level immutability is not WORM hardware and
checksums are not external signatures. The selective route
checks original archive file metadata rather than fully
rehashing that source on every call. An attacker with privilege
to forge the entire filesystem evidence or signatures can
defeat this local trust model. No live Hostinger data, physical
power-loss durability, multi-host consensus or worker hardware
testing has been performed.

**Operator runbook:** `docs/PHASE10_PHYSICAL_ARCHIVE.md`.

**Next:** obtain independent source review of draft PR #11,
reproduce the suite/benchmark on macOS Node 26 with disposable
data, then design versioned cross-host root attestations and
provider-specific persistence tests before any live-data
migration. Do not delete original archival history, bypass
`readJournal()` in sensitive runtime paths or merge to stable
branches without explicit approval.
