# ELDRITCH Phase 10 — Typed State Checkpoint Hydration

**Development candidate:** `assistant/phase10-typed-checkpoint-hydration`,
based on the tested archive-scaling branch. No production deployment,
migration, worker onboarding, history deletion, or `main` merge.

## What actually becomes faster

ELDRITCH's deterministic Gleam state machine previously began at Genesis
and executed every historical event on **every** replay, status projection
and heartbeat tick. Now it can resume from an explicitly created, versioned
checkpoint of the *typed* organism state and apply only later events.

The source journal **still reads and verifies all original history**,
including every archived segment, retained-tail hash, and sequence. This
feature skips old **Gleam transitions**, but it does NOT deliver O(1)
startup time, eliminate journal I/O or replace history with a state summary.
Consumers, idempotent event keys, task approvals, and worker receipts
continue to use the full logical event stream.

No binary or JavaScript runtime object is deserialized. Gleam exposes
a typed constructor with validation for the full organism representation:
`identity`, `generation`, `heartbeats`, `energy`, `discoveries`,
`alarms`, and the four legal organism phases. A separate Gleam result
adapter extracts the typed state without inspecting generated JavaScript
class internals. The host validates numeric bounds, identity and fields.

## Checkpoint file and verification

A private 16-KiB-bounded `organism-checkpoint.json` has:
- schema, Gleam event-transition semantics version, identity, and
  sequence bound to the original organism;
- SHA-256 of the exact event prefix being summarized;
- all typed fields and a status/phase checkpoint proof;
- an outer SHA-256 integrity checksum over the canonical payload.

On reading, the host verifies file type and size, identity, schema,
full event-prefix checksum, numeric/type bounds, typed Gleam hydration,
and state/status proof. Appended events are applied normally afterwards.
A malformed, mismatched, or corrupted **present** checkpoint fails
closed. Missing checkpoint means legacy full state replay remains
available; this optional acceleration does not require an identity
migration or a reinitialization.

**Important limit:** hashes are corruption evidence, not cryptographic
authentication against a privileged writer capable of rewriting
both the checkpoint and journal consistently. The independent
`checkpoint verify`, backup verification and subsystem doctor
also reconstruct complete state from original events and compare
the entire typed state, not merely a status string.

## Operator workflow (trusted local CLI only)

Inspect without modifying files:

```sh
cd cores/gleam
gleam build --target javascript
node host/cli.mjs checkpoint status
node host/cli.mjs checkpoint verify
```

To create/refresh the checkpoint, use a disposable development organism
first; for valuable data obtain and verify an offline snapshot, review
the interlock, and pause it explicitly:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs checkpoint create CREATE_TYPED_ORGANISM_CHECKPOINT
node host/cli.mjs checkpoint verify
node host/cli.mjs ops doctor
node host/cli.mjs ops resume RESUME_ELDRITCH
```

Creating a checkpoint is **not** permitted while running, in emergency
mode, or without the exact acknowledgement. It uses the existing
single-host exclusive file lock and atomic fsync-and-rename persistence.
It does not start any behavior execution or run arbitrary code.
No HTTP endpoint can trigger checkpoint creation.

The latest checkpoint can be refreshed after additional events
arrive, or before/after journal archival: it is tied to event content,
not to where that content is stored on disk.

## Recovery and compatibility

- Before an atomic rename, a process death leaves the old valid
  checkpoint (or no checkpoint). After the rename, it leaves the new
  valid checkpoint. Journal event history is never shortened or changed.
- Full typed replay remains the source of truth, available explicitly
  for verification and rollback. With no optional checkpoint,
  older installations continue using legacy replay.
- Private backups copy the checkpoint, and backup verification and
  isolated restore drills independently replay journal events and
  compare typed state equivalence. If a checkpoint is damaged, restore
  from a known-good snapshot rather than overwriting evidence.
- The compiled code and source tests must run on both supported
  Gleam JavaScript and Erlang targets.
- No physical power-loss, multi-host transactional consensus, or real
  Hostinger storage characteristics are proven by this feature.

For benchmarks, measure both logical event count and
`checkpoint status.replayedEvents`. The latter is the number of
post-checkpoint Gleam transitions, **not** total journal records read.

The `stateVersion` must match `checkpoint_semantics_version()` from
the compiled Gleam core. Future changes to organism event-transition
behavior must explicitly increment that version; stale snapshots
are then rejected until a new checkpoint is created by replaying
the intact original journal. Version matching is a compatibility
guard, not a substitute for independent full-replay verification.
