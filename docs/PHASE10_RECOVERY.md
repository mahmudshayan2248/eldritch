# Phase 10 local recovery capabilities

All validation uses temporary state and loopback sockets. Real Hostinger,
physical Windows worker, external HTTPS and physical power loss remain
unverified. This runbook does not authorize deployment or live-state changes.

## Audit history

After stopping the organism deliberately:

```sh
node host/cli.mjs mesh archive-audit ARCHIVE_MESH_AUDIT
node host/cli.mjs mesh archives
node host/cli.mjs mesh archives 1
node host/cli.mjs ops archive-audit ARCHIVE_RESILIENCE_AUDIT
node host/cli.mjs ops archives
```

Each subsystem retains up to 16 archives in its existing atomic document.
Inspection verifies history before returning data. Resilience archival never
resumes work or resets total revision. Mesh archival does not remove jobs,
credentials, idempotency keys or accepted results. Verified backup and isolated
restore include all archives. At retention capacity, operators need an approved
offline retention design; automatic deletion is intentionally absent.

## Journal delivery

```sh
node host/cli.mjs delivery status
node host/cli.mjs delivery run 16
```

Delivery is explicit and local. The persistent outbox follows the journal,
captures up to 256 retained event references, and submits bounded deterministic
text-analysis jobs containing signal metadata through mesh idempotency keys.
Acknowledgement means the mesh accepted the job, not that processing finished.
Interrupted acknowledgements replay the same key. Emergency state blocks
capture, submission and acknowledgement. Doctor validates the outbox; backup
includes it. Missing identity-bound outboxes fail closed.

Mesh delivery has one fixed consumer; behavior subscriptions and retained
delivery archival are described below. Transactional multi-host
storage remains future work. No network destination or arbitrary action is
accepted from an event. Existing journal files and event formats are unchanged.

## Worker receipt persistence

Set `ELDRITCH_WORKER_DATA` to an absolute owner-private persistent directory on
the worker, separately from coordinator state. A worker saves a fenced result
before completion HTTP and recovers it before claiming new work after restart.
An accepted result replay receives the existing duplicate acknowledgement.
The file includes job inputs/results and must be protected as private data.
The coordinator URL and worker ID must match; credentials are never persisted.

Rejected stale, disabled or stopped receipts stay pending. This protects the
completion evidence, but blocks new claims until operator recovery. No automatic
discard, credential rotation or remote resume is provided. Without configured
worker storage the existing in-memory worker mode remains supported.

## Regression commands

From `cores/gleam`, after building Gleam JavaScript:

```sh
node --test host/mesh-archive.test.mjs host/resilience-archive.test.mjs
node --test host/event-delivery.test.mjs host/worker-outbox.test.mjs
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/validate-network-failures.mjs
```

Crash tests use child-local filesystem instrumentation to deliver SIGKILL at
real atomic rename boundaries. They exercise process death, complete-generation
visibility, durable receipts and duplicate replay. Tests age only confirmed-dead
fixture locks to exercise the existing 30-second stale-owner recovery without
long sleeps. Production lock behavior and write functions have no crash switches.
These checks establish local process recovery; they cannot certify a hosting
provider's storage semantics or survival of physical disk failure.
## Delivery retention

`delivery archive ARCHIVE_EVENT_DELIVERIES` archives only the contiguous
acknowledged prefix. `delivery archives` verifies hashes and checkpoint
continuity against the unchanged journal. Capture retains at most 256 active
records, reports uncaptured backlog, and resumes from the durable cursor.
Sixteen embedded archives are retained; exhaustion fails without deleting
history. This bounds delivery metadata, not the journal or mesh job ledger.

## Durable behavior subscription

`subscriptions run` dispatches one journal event to installed behavior rules;
`subscriptions status` inspects offsets, backlog and dead letters. Dispatch is
explicit and local, not an unauthenticated HTTP action. A durable 30-second
dispatch lease fences concurrent acknowledgements. Crashed dispatches replay
idempotent planning. Failures retry at 1s and 2s backoff, then enter a bounded
64-event dead-letter ledger. No task execution or approval bypass occurs.
Task-capacity exhaustion rejects the whole admission instead of truncating
dependencies. Exhausted dead-letter capacity blocks progress without deletion.
This version supports the allowlisted behavior consumer only, not arbitrary
subscriber plugins or network webhooks. Journal retention remains unchanged.

## Explicit worker receipt resolution

`node host/worker.mjs resolve RESOLVE_WORKER_RECEIPT` uses the configured
worker credential and `ELDRITCH_WORKER_DATA` to query a scoped read-only
coordinator receipt endpoint. Active receipts cannot be cleared. Accepted or
stale receipts are cleared only after a matching response, retaining bounded
hash-chained resolution metadata (64 records). Unknown receipts, authentication
errors and transport failures preserve pending evidence. Inspection works while
stopped but never resumes the organism or accepts stale results. No credentials
or raw lease secrets are retained in resolution history.

## Deterministic memory index

`memory index` builds a bounded, atomic, rebuildable index of existing immutable
observations. `memory retrieve "lease recovery"` intersects normalized terms;
`memory index-status` verifies the complete projection against authoritative
records, including timestamps and origins. Revision relationships link only
the same source URL and item ID, ordered by observed time and hash; they do not
assert causation or factual truth. Queries retain original source provenance.
Limits: 10k observations, 50k terms, 250k postings, 32MiB index bytes.

When an index exists, behavior summaries attach up to three observations known
at the triggering event's timestamp, with sourced revision links. No index
preserves legacy summaries. Changed memory makes an existing index stale;
rebuild explicitly before executing summaries. Corruption/staleness rejects
execution without committing partial task results. Doctor reports a warning;
backup verification includes the derived index. This version fully verifies
records per query: it is a correctness baseline, not a search-speed benchmark.


## Reviewed behavior dead-letter replay — development candidate

The isolated `assistant/phase10-deadletter-replay` branch adds explicit local
operator recovery for the fixed deterministic behavior subscriber. The feature
does not deploy, create a network endpoint, execute approved tasks, or reactivate
stopped operation.

After reviewing and repairing the cause of the original failed subscription,
inspect the exact sequence with `subscriptions status`, then in a **trusted
local CLI** run:

```sh
node host/cli.mjs subscriptions status
node host/cli.mjs subscriptions replay 1 REPLAY_BEHAVIOR_DEAD_LETTER
node host/cli.mjs subscriptions status
node host/cli.mjs behavior tasks
```

Replace `1` with the exact dead-letter sequence. Do not run a replay
against valuable production state until the operator has examined the event,
original task ledger, active safety mode and verified backup.

**Safety guarantees and limitations:**

- Replay is **never automatic**. The original journal sequence, event digest,
  failure reason and three original dispatch attempts remain unchanged.
- A separate per-letter recovery record tracks a 30-second fenced claim,
  at most two explicit recovery attempts, retry delay, and terminal
  `recovered`/`exhausted` outcome.
- A crashed operator may leave a claim outstanding; re-invocation after lease
  expiry is required. The existing planner deduplication key prevents another
  task for the same rule/event pair. A second uncertain crash is marked
  exhausted for manual inspection; it is **not retried forever**.
- An event that creates no matching or already-present task does not count as
  recovered merely because the schedule function returned successfully.
- The existing `running/paused/emergency` safety interlock, task capacity,
  rule validation, approval requirements, task ledger and operator access
  restrictions all remain enforced.
- The implementation deliberately does **not** execute scheduled tasks:
  replayed rules requiring human approval remain `awaiting_approval`.
- In case of changed rules, a recovery can create a *new* deterministic
  task for the original event. **Operator review is required** to ensure
  the changed rules are appropriate before invoking the recovery.
- The local JSON ledger provides bounded process recovery, not multi-host
  transactional consensus or physical disk durability.

All new regression tests use temporary isolated state. Crash tests terminate
only disposable child processes with SIGKILL, and retry only after a verified
dead owner lock. Existing user data, hosting and remote workers remain
untouched.

## Terminal mesh-job retention (independent review candidate)

The `assistant/phase10-mesh-retention` branch introduces explicit,
pause-only retention of **finished, dead and cancelled** coordinator jobs.
Archived jobs remain in `mesh-state.json` with their full original
work specification, content fingerprint, idempotency key, result,
receipt and fence. Retaining full records allows safe duplicate submit,
worker completion reconciliation, historical audit inspection and
verified backups. There is no deletion of authoritative evidence.

To use after verifying backups and pausing the organism through the
trusted operator interlock:

```bash
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh job-archives
node host/cli.mjs mesh archive-jobs ARCHIVE_TERMINAL_MESH_JOBS
node host/cli.mjs mesh job-archives
node host/cli.mjs mesh status
node host/cli.mjs ops resume RESUME_ELDRITCH
```

Archive constraints: maximum **64 terminal jobs per archive**, **16
retained archives**. No pending/leased job is removed, and any active
lease blocks the entire archive operation. Archives are serialized into
the *same* atomic coordinator JSON ledger, with hash-chain integrity
checks and global uniqueness of job IDs/idempotency keys. The operator
must remain in paused/emergency mode while archiving. Stale receipts
stay fenced and completed duplicate receipts remain verifiable.
These limits are deliberately bounded: once the 16 archives fill,
further archival stops; the feature is not unbounded compaction.

Read-only archive inspection reveals counts/statuses/hashes but not
private specifications or worker credentials. Jobs inside an archive
are not listed by the active `mesh jobs` command; their original
receipt/deduplication semantics remain enforced by the coordinator.

Regression tests cover replay and worker completion, mismatched
idempotency fingerprints, live lease refusal, pause gate, archive
capacity, hash corruption, verified backup and actual child SIGKILL
before/after the archive file rename.

This is **single-host** bounded retention, not a distributed transactional
store or tested physical power-loss durability. Release candidate is
not deployed. Separate independent source review is required before
using it on a live ledger.
