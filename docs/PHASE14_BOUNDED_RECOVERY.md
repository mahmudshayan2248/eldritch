# Phase 14 — opt-in bounded recovery and persistent health history

**Scope:** Single-host coordinator only. No production deployment, daemon installation, external polling, autonomous worker enrollment, arbitrary code, multi-host consensus, or automatic job reassignment.

## Opt-in recovery cadence

Default state is **disabled**. Configuration is an explicit local operator action that requires the coordinator to be **paused**, so a changed schedule cannot be silently enabled while jobs execute.

```sh
cd cores/gleam
node host/cli.mjs mesh recovery status
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh recovery configure enable 300000 4 CONFIGURE_MESH_RECOVERY_SCHEDULE
node host/cli.mjs ops resume RESUME_ELDRITCH
node host/cli.mjs mesh recovery plan
node host/cli.mjs mesh recovery tick RUN_SCHEDULED_MESH_RECOVERY
```

To disable, pause then use `mesh recovery configure disable 300000 4 CONFIGURE_MESH_RECOVERY_SCHEDULE`. Configuration and tick acknowledgement strings are explicit intent checks, **not** authentication credentials.

- Minimum interval 60 seconds; maximum 60 minutes.
- Maximum 1–8 expired leases reclaimed per successful tick.
- `plan` previews eligibility and count without writing state.
- `tick` is an **operator-invoked action**; an owner may optionally add their *own* scheduler/cron to run it at the configured interval. No scheduler is installed or activated by the repository.
- The in-ledger, persisted cooldown check and fenced lease release run under the **same exclusive local file lock** as existing mesh mutations. A pause/emergency transition cannot race that guarded mutation on this same coordinator.
- No lease is revoked before its actual expiry, no unexpired work is reassigned, and no worker is selected or contacted by a tick. Existing authorized workers claim pending jobs with fresh fencing after exponential backoff.
- Every reclaimed lease preserves original idempotency keys and uses the existing audit chain. Low audit capacity fails before any revoke, and exhausted counters block rather than wrap.
- The operator interlock is never automatically resumed. A disabled schedule cannot be ticked. A reversed coordinator clock fails closed.

This does **not** make a second machine a fault-tolerant coordinator. Losing the single coordinator leaves the ledger unavailable.

## Recorded health history

```sh
node host/cli.mjs mesh health
node host/cli.mjs mesh health-record RECORD_MESH_HEALTH
node host/cli.mjs mesh health-history
```

A health sample is added only by an explicit `health-record` invocation. At most 64 entries are retained in `mesh-health-history.json`, with monotonic timestamps, previous-hash chaining and identity binding. Capacity exhaustion refuses new records; there is no silent pruning. Do not treat an internal hash as protection from an administrator with full filesystem write access.

Entries contain aggregate condition, worker counts, expired lease count and finding codes—**not credentials, job specs, result payloads or individual worker receipt secrets**. Unlike ephemeral physical archive sidecars, this history is included in the verified snapshot file allowlist; the backup verifier validates the full record chain.

## Verification and deployment gate

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase14-recovery-schedule.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

PR CI must pass both runtime targets, Node regression glob, packaging and topology checks before merging. Recovery is deliberately not invoked by normal `cycle`, `run`, an HTTP worker route, or `/health`. No real deployment or physical power-loss verification is claimed.
