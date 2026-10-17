# ELDRITCH — Lossless Journal Checkpoints and Hot-File Compaction

**Status:** GitHub review candidate on `assistant/phase10-journal-checkpoints`,
based on pushed Phase 10 commit `7a812fa`. Not deployed. `main` and the
operator's existing native identity/data are unchanged.

## Purpose

The organism's `chronicle.jsonl` is a 1-based, append-only event stream.
Other subsystems use `readJournal()[sequence - 1]`, including subscriptions,
durable delivery, behavior, analytics and runtime replay. Simply deleting a
prefix would cause incorrect results, duplicate jobs and unsafe restarts.

This implementation introduces **lossless archival compaction**. The oldest
contiguous hot events are stored, in full, in a private, bounded
`chronicle-archive.json` manifest, including their original IDs, keys,
sequences and data. The hot `chronicle.jsonl` file is then rewritten with
only the remaining suffix. Reading reconstructs the exact original sequence
from both files; neither logical event history nor subscriber offsets change.

Each archived segment records a digest chained to its predecessor and an
independently verified **typed Gleam state proof** computed from all events
up to that segment. Hashes detect accidental corruption but are NOT digital
signatures, physical-disk durability attestations or anti-forgery protection
against a privileged writer.

**Bounds:** at most 256 events per segment, at most 16 retained segments,
and a 16 MiB archive-file cap. The active journal remains subject to its
existing 32 MiB/100,000-logical-event limits. Archive exhaustion fails
closed; no archived events are discarded to regain capacity. This is a
bounded first step, NOT arbitrary indefinite retention.

## Operator commands

These commands are local-only; no HTTP archival route is added. Inspect and
plan first:

```sh
cd cores/gleam
gleam build --target javascript
node host/cli.mjs journal status
node host/cli.mjs journal plan 256
```

`journal plan` verifies all previous checkpoints and reports how many
events would move, the projected hot file size and remaining archive slots.
It does not modify data, and is safe to use while the organism is running.

For an actual archive, **first make and verify a private backup**, then
pause the organism using its existing explicit safety interlock. Review the
plan and invoke the archive with its exact acknowledgement:

```sh
node host/cli.mjs backup /absolute/private/snapshot-directory
node host/cli.mjs backup verify /absolute/private/snapshot-directory
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs journal archive ARCHIVE_ELDRITCH_JOURNAL 256
node host/cli.mjs journal status
node host/cli.mjs ops doctor
node host/cli.mjs ops resume RESUME_ELDRITCH
```

Do not paste these commands into a production host without individually
reviewing its state, a recent verified backup, and the release plan.
The operator can archive smaller batches using a count between 1 and 256.

## Recovery and compatibility

The write order is chosen for crash recovery:

1. Verify current journal and every previous typed checkpoint.
2. Atomically write and fsync a new manifest containing the original events
   and their typed replay checkpoint.
3. Atomically bind `journalArchiveRequired: true` to the organism identity.
4. Atomically rewrite `chronicle.jsonl` to the unarchived suffix.
5. Re-read the full reconstructed stream and compare an exact event digest,
   then re-check every typed checkpoint.

If the process dies after step 2 but before step 4, hot and archived events
overlap. The reader requires identical event contents at every overlapping
sequence and returns each only once. Re-running the archive command while
paused completes the interrupted normalization without adding another
segment. If the archive disappears after binding to identity, all subsequent
reads and writes fail closed until a verified backup is restored.

Legacy instances with no archive remain readable. The original typed
Gleam replay, event indexes, idempotency checks, behavior approval gates,
outbox offsets and read-only API continue to use the reconstructed complete
journal. **The journal is not reduced to summary-only state**; every
historical event needed by downstream consumers remains accessible.

## Retained-tail protection

Each segment also seals a count and content hash of the **entire logical
journal that existed when that archive segment was committed**. Future
appends may extend the stream, but the sealed high-water prefix must still
exist byte-for-byte as the same parsed event records. If a remaining
unarchived hot suffix is truncated or modified, reconstructed reads fail
closed rather than treating the missing records as normal compaction.

Initialization also refuses to recreate `chronicle.jsonl` when an
existing identity is present. The legacy `readJournal` interface is
preserved; these are intentionally stronger data-integrity rules.

The typed Gleam proof and retained-tail hash are separate checks: even
if a filesystem writer recomputes segment and tail hashes after changing
event contents, an unchanged typed replay checkpoint detects changed
organism state. Neither local check prevents a privileged attacker from
rewriting *every* checkpoint consistently. Keep independent backups.

## Tests and remaining limits

The isolated Node test suite exercises subscriber offsets, outbox cursors,
original event keys, multi-segment history, corrupted/missing archives,
symlinked archives, tail loss, archive capacity, backup verification and
restoration, and real SIGKILL before/after archive, identity and hot
journal atomic renames. No live user data or hosting system is touched.

State replay remains **full-history**, rather than rehydrating a Gleam
state from a stored checkpoint. This deliberately preserves compatibility
with dependent consumers, at the cost of replay CPU and archive size.
Compaction moves bytes out of the hot file but **does not delete
authoritative history or free all disk space**.

Production migration remains blocked pending a reviewed release, an
offline verified backup, Hostinger persistence tests, and physical
crash/power-loss testing. No multi-writer consensus or cross-host
transactional storage is implemented.
