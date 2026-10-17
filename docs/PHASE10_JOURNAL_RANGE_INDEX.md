# Phase 10 — Optional sparse journal range index

**Review candidate:** `assistant/phase10-journal-range-index` (draft PR #9),
based on the verified `assistant/phase10-replay-performance` branch.

## Intent and boundary

ELDRITCH's complete `readJournal()` remains the authoritative source for
organism replay, safety and behavior, worker receipts, subscriptions,
idempotency and writes. It validates all archived and hot event records
on each invocation, including retained-tail history anchors.

The new `chronicle-range-index.json` is an **optional, ephemeral,
rebuildable lookup aid** for inspecting *specific physical hot-journal
ranges*. An indexed result proves only the chunks returned match a
snapshot built from an earlier fully verified journal. **It does not
prove unrelated history is currently intact.** Therefore no sensitive
runtime path consumes indexed ranges.

The file is bounded to 2 MiB, at most 2,048 chunks of at most 64
events or 1 MiB each. Its content includes the persistent identity,
archive head/count, first hot sequence, physical offsets, event ranges,
chunk SHA-256 hashes, hot-file SHA-256, an inode/size/timestamp signature
and an index checksum. These hashes protect against accidental damage,
not against a privileged attacker who can rewrite all evidence.

## Operator commands

First configure a disposable `ELDRITCH_NATIVE_DATA` directory that
contains a separate initialized organism. All commands are local-only.
Inspection never starts or initializes the organism:

```sh
cd cores/gleam
gleam build --target javascript
node host/cli.mjs journal-index status
```

To build an index, the organism must be explicitly paused and its
authoritative journal must pass a complete validation. Any partially
committed journal archive (duplicate hot/archive overlap after a crash)
must be finalized first.

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs journal-index build BUILD_JOURNAL_RANGE_INDEX
node host/cli.mjs journal-index verify
node host/cli.mjs journal-index status
node host/cli.mjs journal-index range 71 20
node host/cli.mjs ops resume RESUME_ELDRITCH
```

The range example applies only when absolute sequences 71–90 are
present in the **hot** physical file. Archived sequences are not
accessible through this index; obtain those from fully verified
historical `readJournal()` instead.

- `status` validates the checksummed index, archive head and current
  hot-file metadata, and reports whether it is stale; it does not
  verify the entire hot-file content.
- `range START LIMIT` requires a fresh index, limits requests to
  1–200 events, reads only overlapping physical chunks, hashes each
  selected chunk and checks its sequence and event boundaries.
  Results explicitly say `fullHistoryVerified:false`.
- `verify` reads the **entire** authoritative journal, hashes every hot
  byte and compares all chunk offsets and digests against the index.
- `build` requires exact acknowledgement and paused mode. It uses the
  existing exclusive single-host file lock, validates the original
  stream, then atomically writes the rebuildable sidecar.

## Staleness and crash recovery

A successful ordinary journal append changes its physical size and/or
timestamps, making the index stale. A journal compaction changes the
archive head, the first hot sequence and hot-file fingerprint, also
making the index stale. A stale index refuses `range` and `verify`
until the operator explicitly pauses and rebuilds it. It does not
prevent normal authoritative writes, replay or recovery.

If the index write is interrupted before its atomic rename, the old
index (or no index) survives; after rename, the complete new index
survives. A stale/corrupt/missing index must never be treated as
evidence that original events were lost. It can be rebuilt after
restoring or repairing original journal data.

The index is deliberately excluded from the private backup manifest
and restore, because inode and timestamps are specific to a local
filesystem generation. Restoring a verified snapshot recreates the
original event history; the optional index must be rebuilt separately.

## Guarantees and limitations

The full indexed file's metadata signature is checked before and
after each selective read, and the selected chunk is hashed. This
detects normal append/compaction and selected-range tampering, but it
cannot prove that unrelated hot chunks are intact without running
`journal-index verify`. Filesystems and privileged processes with the
ability to alter both journal content and local checksum evidence are
outside its cryptographic trust model.

The archive manifest is independently verified and identity-checked
before range reads, but this is not a complete archived-history
cryptographic signature. Indexed ranges are **not** safe to use for
approval decisions, append fencing, durable replay or user-facing
attestations of complete historical integrity.

The source journal remains bounded at 100,000 logical events; this
feature does **not** expand retention, delete records, replace typed
checkpoints, guarantee faster writes or provide multi-host consistency.
The single-host lock and emergency-stop protections are unchanged.

The regression suite tests stale indexes, cross-chunk ranges,
archive head changes, corruption/forged sidecar metadata, symlink
attacks, backup exclusion, missing-source CLI safety and true child
SIGKILL before/after index atomic rename. Passing CI validates the
implementation within those constraints, not physical power-loss
or Hostinger operational behavior.


## Disposable range benchmark

The optional `host/journal-index-benchmark.mjs` creates its own
temporary organism containing 200–8,192 bounded synthetic events
and runs three to twenty samples. It compares a full
`readJournal().slice(-100)` operation with the equivalent
`readIndexedHotRange` of 100 events, and times an independent
full index audit. It checks the returned event contents match
the authoritative history before reporting performance.

From `cores/gleam`:

```sh
gleam build --target javascript
node host/journal-index-benchmark.mjs 2048 7
```

Results include median, p95, minimum and maximum milliseconds,
but are observational and do not prove a durable speedup.
The indexed-range path reads only selected hot chunks plus the
archive manifest. The full-history path validates all events.
Their assurance guarantees are *not equivalent*, so a faster
number is not grounds to substitute indexing for sensitive reads.

The benchmark ignores the actual organism's configured
`ELDRITCH_NATIVE_DATA` and deletes its temporary fixture.
GitHub Actions runs a five-sample, 2,048-event benchmark,
without imposing timing thresholds.
