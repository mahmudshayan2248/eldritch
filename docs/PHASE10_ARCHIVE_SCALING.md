# Phase 10 — One-pass journal archive verification

**Candidate:** `assistant/phase10-archive-scan-scaling` (based on the
tested `assistant/phase10-integrated-recovery` branch). This is
a performance and integrity hardening milestone, not a migration.
No data format, original journal event, archive segment or checksum is
removed or rewritten.

## Why

The first lossless checkpoint implementation validated every
`replayAnchor` by serializing and hashing the event prefix again, and
verified every typed Gleam checkpoint by restarting from the Genesis
state. When many segments accumulated, each validation repeated work
from earlier segments. Archive capacity was bounded at 16 segments,
but the duplication unnecessarily increased CPU demand and read latency.

## Improvements

**High-water SHA-256 anchors:** A rolling hash reconstructs the exact
JSON representation of event arrays, emitting the same SHA-256 at
each historical `replayAnchor.count`. Each `hash.copy()` closes the
JSON array without mutating the running digest. It supports multiple
segments with identical high-water counts (common when archiving a
fixed backlog). Any missing, altered or out-of-order prefix is rejected.

**Typed Gleam checkpoints:** One forward replay applies every event
once and checks the exact deterministic `status_line`,
`is_quarantined`, and SHA-256 checkpoint at each archived
`segment.end`. This replaces repeated Genesis-to-checkpoint
replays. Malformed or mismatched checkpoint structures still fail
closed. The archive creation path continues to compute the proposed
prefix checkpoint independently before writing it.

**Reduced repeated reads:** `journal plan` and the archival
preflight reuse the same verified read of identity, archive, journal
and replay result rather than rereading all history solely to obtain
the typed status hash.

**Read-only diagnostics:** `journal status` and `journal plan`
add `archiveBytes`, `archiveByteCapacity`,
`archiveSlotsRemaining`, and `replayTransitionsVerified`.
They do not initialize an organism or mutate its state.

## Verification

The focused `host/archive-scan-scaling.test.mjs` tests:
- Full 16-segment pressure without loss of event identity or typed
  state; inspection reports one logical replay transition per event.
- Growing high-water anchors after new signals arrive between
  compactions and after a verified snapshot/restore drill.
- Recalculated archive checksums failing closed when an older
  high-water count is substituted out of chronological order.
- Repeated status and planning calls leaving both journal files
  byte-identical.

The existing crash, dead-letter, mesh retention and full Phase 10
integration suites must continue passing. Test timing is deliberately
not an assertion: it depends on the machine and CI runner load.
The improvement is established structurally by single-pass algorithms
and validated with historical compatibility and integrity tests.

## Limits

The entire historical logical journal is still reconstructed and
verified. This does **not** implement snapshot-only state hydration,
indefinite retention, distributed transactions, or physical disk
power-loss durability. The archive remains limited to 16 segments of
256 original events each and 16 MiB of archive metadata/content.

Do not deploy or migrate a live organism without an independent
backup, restore rehearsal and operator approval.
