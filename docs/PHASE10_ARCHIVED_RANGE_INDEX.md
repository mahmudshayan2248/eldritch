# Phase 10 — Archived and mixed journal range locators

**Status:** independent draft development PR #10 against the verified
`assistant/phase10-journal-range-index` branch. This adds **schema 2**
to the optional rebuildable index and leaves all original journal data,
checksum chains, typed checkpoints and operational safety fences unchanged.

## Which history is indexed?

The authoritative original event stream uses absolute event sequence
numbers starting at 1. Lossless compaction moves old events into the
bounded `chronicle-archive.json` manifest while retaining every original
record; `chronicle.jsonl` holds the later hot suffix.

Previously the read-only range index could seek only into the hot suffix.
Its new schema 2 adds up to 16 bounded archive-segment locators:

- original segment number, first and last absolute sequence;
- immutable segment chain digest and SHA-256 of its contained events;
- original archive head/count and a physical archive file signature;
- existing hot-file hash, physical offset/chunk table and source signature;
- outer schema-versioned integrity checksum.

The legacy schema 1 hot-only index continues to support hot ranges.
An explicit paused rebuild upgrades the optional index to schema 2.

## Local-only operator commands

Configure `ELDRITCH_NATIVE_DATA` to a separate disposable organism first
for testing. From `cores/gleam` after building Gleam JavaScript:

```sh
node host/cli.mjs journal-index status
node host/cli.mjs journal-index verify

# Only when previously paused and original data is verified:
node host/cli.mjs journal-index build BUILD_JOURNAL_RANGE_INDEX

# Only when the requested absolute sequence range exists:
node host/cli.mjs journal-index archive-range 1 20
node host/cli.mjs journal-index logical-range 95 30
node host/cli.mjs journal-index range 150 10
```

- `archive-range START COUNT` selects only archived events and
  refuses hot suffix events.
- `logical-range START COUNT` supports an archived-only, hot-only or
  mixed archive-to-hot request, retaining each original sequence.
- `range START COUNT` remains hot-only for compatibility.
- Requests are limited to 1–200 events. The optional sidecar is
  atomically rebuilt under the existing exclusive single-host lock,
  with explicit acknowledgement and paused mode.

Append or compaction changes source metadata and invalidates the
entire optional index generation; read-only range requests reject stale
generations until the operator performs a fully verified rebuild.
An interrupted index rename yields the old or new valid generation.
A corrupt, deleted or stale sidecar does not affect authoritative
`readJournal()` replay, event writes or backup restoration.

## Security and verification scope

**This is a logical archive-segment locator, not a physical archive seek
index.** The archive is currently one bounded JSON manifest, not
individually seekable segment files. Archived-range inspection must
load and verify the **entire archived manifest**, including every
segment hash and original identity/archive binding, before selecting
the requested segment. It avoids a full hot-journal read, but it does
not provide constant-time physical archive lookups.

The integrity scope of each operation is explicit:

| Command | Archived manifest | Hot journal | Gleam typed replay |
|---|---|---|---|
| `archive-range` | Full manifest/chain | Metadata only | No |
| `logical-range` (mixed) | Full manifest/chain | Selected chunks | No |
| `range` (hot) | Full manifest/chain | Selected chunks | No |
| `verify` | Full original history | Full original history | No |
| `journal status` / `checkpoint verify` | Full original history | Full original history | Typed transitions |

Returned index-range responses always set
`fullHistoryVerified:false` and `typedReplayVerified:false`, including
when the requested events themselves have been verified against an
archived manifest. Full-history verification additionally checks
retained-tail high-water fingerprints and entire original event
continuity, and typed verification explicitly recomputes Gleam state.
Neither is replaced by the optional locator.

Hash checks detect accidental damage or inconsistent source generations;
they are **not digital signatures** against attackers able to rewrite
the journal, index, identity and manifest consistently. Metadata
signatures cannot eliminate an adversarial write race. Multi-host
transactional persistence, physical power-loss durability, true
snapshot-only replay and a Hostinger deployment are not implemented.

The optional index is intentionally omitted from private backups
because inode/timestamp signatures are not portable. The complete
archived event records, original hot suffix, identity and verified
checkpoint are preserved by the existing backup/restore mechanisms.

## Test strategy

The new `host/journal-archived-range.test.mjs` covers archived-segment
boundaries, cross-boundary logical continuity, stale source generations,
recalculated forged locator checksums, corrupted original archive,
legacy schema 1 compatibility, archive-free histories, nonportable
backup exclusion, live CLI read-only inspection and process SIGKILL
before/after the optional index's atomic commit.

Use the full Node + Gleam JavaScript/Erlang GitHub Actions matrix to
validate the combined history before considering a merge. A passing
test suite does not certify deployment to persistent hosting or a
physical worker.
