# Phase 10 — Immutable physical archive segment sidecars

**Review candidate:** `assistant/phase10-physical-archive-sidecar`
(draft PR #11), based on the reviewed archive-locator development branch.
This is a **non-destructive shadow-storage build**, not an in-place
migration of the authoritative journal.

## Why

Prior milestones store historical journal events inside a bounded
`chronicle-archive.json` source. Indexing can locate the correct logical
segment, but every archival-range request still must load the entire
monolithic archive source to verify the hash chain and select events.

The new optional `chronicle-segments/` directory holds up to 16 separately
addressable, application-immutable copies of those original segments:

```text
.eldritch-native/
  identity.json
  chronicle.jsonl                    # authoritative hot suffix
  chronicle-archive.json             # authoritative original archive
  organism-checkpoint.json          # optional typed replay acceleration
  chronicle-segments/                # optional derived shadow copies
    catalog.json                     # atomic commit-last catalog
    segment-0001-<sha256>.json
    segment-0002-<sha256>.json
```

The file names are derived from the **original segment chain digests**.
Physical copies preserve every event, absolute sequence, provenance, source
checkpoint, original replay anchor and previous-segment hash. Existing
paths are never overwritten; a filesystem-level exclusive hard-link commits
each fully written segment copy, and a bounded atomic catalog is written
**only after every segment file is verified**. The source archive, journal
and identity are never rewritten by this build.

The catalog contains the original identity, SHA-256 of the entire source
archive bytes, original archive head/count, source file inode/size/
timestamps and a bounded per-file sequence-range/hash table, plus its
own integrity checksum. It is a **local corruption check**, not a
cryptographic signature signed by an external trusted key.

## Trusted local operator commands

Inspect the optional copy without mutating anything:

```sh
cd cores/gleam
gleam build --target javascript
node host/cli.mjs journal-segments status
```

In an **isolated disposable test organism**, verify the original backup
and set the existing trusted interlock to paused before creating the
physical copies:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs journal-segments build BUILD_PHYSICAL_ARCHIVE_SEGMENTS
node host/cli.mjs journal-segments status
node host/cli.mjs journal-segments range 40 20
node host/cli.mjs journal-segments verify
node host/cli.mjs ops resume RESUME_ELDRITCH
```

`journal-segments build` refuses to run if the archive is empty,
the organism is not explicitly paused, the acknowledgement is wrong,
or any original replay/hash check fails. It acquires the existing
exclusive single-host filesystem lock. Its build steps are:

1. Validate the full original `readJournal()` stream, all archived
   record sequences and retained-tail SHA-256 anchors.
2. Parse and verify the original archive manifest/chain.
3. Validate any previously recorded catalog, read the authoritative
   archive fingerprint, then materialize or verify each immutable
   content-addressed physical segment copy.
4. Recheck the original archive's source signature and atomically
   commit a versioned, checksummed catalog **last**.
5. Perform independent verification of the original source, every
   physical segment copy, and typed replay.

Once built, `journal-segments range START COUNT` (1–200 events) reads
only the small catalog, the organism identity, original archive **file
metadata**, and requested physical segment files. Each selected file
is compared with its previously committed SHA-256, validates its
original segment hash and sequence bounds, and is checked against the
same source generation again before returning.

The range response explicitly states `fullHistoryVerified:false`,
`sourceArchiveFullyRead:false` and `typedReplayVerified:false`.
It does not read or verify unrequested physical copies or the full
hot journal. **Only `journal-segments verify` performs a full
source/history and typed-state proof**, and all sensitive runtime
operations continue using `readJournal()`.

## Persistence, backups and recovery

- Ordinary hot-only appends do not change the original archive file,
  so a valid shadow catalog can serve the same historic events.
- A new journal archive segment or any archive-file rewrite changes
  the source version. Selective shadow reads refuse the stale
  catalog until an explicit fully verified paused rebuild.
- Previously materialized valid segment copies are reused by digest;
  newly archived segments are added without deleting prior copies.
- During a crash before a segment's exclusive hard-link, only a
  leftover temporary file may exist. After that link, the copy exists
  completely. A crash before the catalog atomic rename leaves an
  absent/stale prior catalog; after rename, the complete new catalog
  exists. A retry verifies existing copies before reuse.
- A corrupt, missing, symlinked or unexpectedly modified sidecar is
  rejected for selective reads and cannot change the authoritative
  replay/history. Damaged sidecar evidence is not silently deleted
  or rewritten; review/quarantine it offline and rebuild only after
  confirming an independent original source backup.
- The `chronicle-segments/` directory is deliberately **excluded from
  the manifest-verified snapshot**. Original archive/event history is
  preserved and verified during backup/restore. Physical sidecars are
  host-generation-specific acceleration data that can be recreated.

Memory and disk bounds remain explicit: at most 16 original archive
segments, 16 MiB authoritative source/individual segment cap, 128 KiB
catalog, 64 files in the derived directory, and a 200-event query cap.
Accumulating stale/orphan segment copies eventually reaches a bounded
capacity limit and requires operator review; it never triggers
automatic deletion of source history.

## Integrity and performance limitations

The original archive file's stat metadata is checked before/after a
selective read, but its **whole-file SHA-256 is not recomputed on
that fast path**. An ordinary modification or replacement will mark
the catalog stale; a privileged adversary able to manipulate the
filesystem metadata and rewrite the source/sidecars/cached evidence
can evade local corruption checks. No external signature trust root
or multi-host transactional proof exists.

A selective read verifies **selected** physical segments, but not
untouched source segments, historical retained-tail anchors against
the current hot journal, or Gleam state. Source-relative replay
equivalence is proven only by `journal-segments verify` and original
runtime integrity checks. Under no circumstances should the new fast
read authorize event appends, worker completion, admin approvals,
behavior execution, emergency-stop changes or backup signatures.

The new physical files allow a query for one archive segment to
avoid loading all other source segments. This is an **asymptotic I/O
improvement in this specific read-only lookup path**; real-world
startup/host-provider latency and durable crash/power-loss guarantees
remain unmeasured. This is not a migration to a distributed log
database, nor does it remove the 16-segment retention limit.

## Validation

The isolated `host/journal-physical-archive.test.mjs` suite covers
full source continuity, selected-segment-only physical reads,
archival growth and hot appends, immutable-copy reuse, forged
catalog bounds, corrupt/missing/symlinked files, verified
backup/restore exclusion, exact range limits, and child process
SIGKILL before/after hard-link and catalog rename. Full CI
also runs the previous Node/Gleam JS/Erlang, network failure,
topology, and managed hosting packaging tests.

Do not deploy or run this build against valuable live data without
a verified offline backup, review and explicit release authorization.


## Reproducible, scope-aware performance comparison

The optional `host/physical-archive-benchmark.mjs` generates its own
disposable private organism with 256–2,048 synthetic events in
256-event increments and 3–10 timing samples. It never reads or
modifies the operator's real identity, configured data directory,
live worker or external network. Its materialization stage fully
validates and archives the original events, builds the earlier
logical index, and creates the new physical segment copies.

From `cores/gleam` after building JavaScript:

```sh
node host/physical-archive-benchmark.mjs 1024 5
```

It first confirms that both archived lookup modes reproduce the
exact last 100 source event objects from `readJournal()`.
It reports median, minimum, maximum and p95 observed latencies for
the previous monolithic archive locator, the physical selective
segment read, and complete authoritative history validation.

GitHub Actions run `39096128233` recorded the following medians on
one warmed CI runner, 1,024 archived events in four segments and
three timing samples:

| Path | Median milliseconds |
|---|---:|
| Previous monolithic archive-range lookup | 5.358 |
| Physical selected-segment lookup | 0.733 |
| Complete authoritative journal verification | 2.703 |

This is a single observational benchmark, **not a guaranteed
production speedup** or a cold-disk test. The selective read checks
the catalog and requested immutable files against a previous
verified source generation; full authoritative validation checks
current archive source, hot history and replay anchors. Their
integrity guarantees are not interchangeable. CI intentionally
does not use timing thresholds as acceptance criteria.

The full GitHub Actions run passed **224 Node tests with zero failures**,
both Gleam JavaScript and Erlang jobs, and existing topology,
network-fault and managed-hosting packaging checks. Physical
power-loss durability, provider-specific storage latency and
multi-host concurrency remain untested.
