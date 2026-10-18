# Phase 13 — Passive mesh health and coordinator-process recovery

**Status:** Experimental draft. This milestone does not authorize automatic remote recovery, production deployments, or changes to ELDRITCH's single-writer architecture.

## New observer

The `mesh-health.mjs` inspector aggregates the validated coordinator ledger, registered worker heartbeats, current job states and operator safety interlock. All reads are local, bounded, and explicitly **non-mutating**. A missing identity, invalid audit, or corrupted ledger fails closed instead of reporting healthy.

Operators can inspect with:

```sh
cd cores/gleam
node host/cli.mjs mesh health
```

The authenticated administrator API provides `GET /api/v1/mesh/health` using the same strong admin bearer token rules as `/api/v1/mesh/status`. **Worker credentials cannot access this endpoint.**

### Report meanings

- `healthy`: no currently detected ledger liveness findings; this is not a promise of network availability.
- `degraded`: worker unavailability, ownership uncertainty, or a ready queue without any online registered worker.
- `critical`: an expired lease or exhausted queue/audit capacity needs operator attention.
- `stopped`: operator pause/emergency takes precedence over health severity, while the report retains the underlying findings and queue counters.

Worker `never_seen` is different from `offline`. `clock_skew` flags heartbeat timestamps from the future. A registered worker is online only according to the existing bounded heartbeat window, **not** a verified current socket connection. Existing stale lease counts are observations, not a recovery action.

The report deliberately does not include tokens, job specifications, credentials, receipt IDs or execution output. It returns `readOnly:true`, `recoveryPerformed:false`, `localLedgerValidated:true`, `physicallyDistributed:false`, and `singleCoordinator:true`.

## Recovery and fault tests

`host/phase13-restart-health.test.mjs` exercises:

1. Missing identity fails closed without filesystem initialization.
2. Healthy observation is deterministic, read-only and secret-free.
3. An offline worker with queued work degrades status without claiming work.
4. Expired leases raise a critical finding; emergency stop remains effective.
5. A **fresh Node process** re-reads the durable mesh ledger, resumes an existing live lease and commits exactly one fenced completion; a duplicate is idempotent.
6. A forged audit event prevents any green health report.
7. Administrator HTTP health requires the administrator bearer token and does not mutate the ledger.

This is a *process-boundary restart simulation*, not a killed production coordinator, machine power-loss, hardware network-partition or physically independent distributed deployment. The existing Phase 12 transport fault matrix and earlier SIGKILL receipt tests provide separate fault coverage.

## Verify

```sh
cd cores/gleam
gleam check --target javascript
gleam test --target javascript
gleam test --target erlang
node --test host/phase12-fault-injection.test.mjs host/phase13-restart-health.test.mjs
node --test host/*.test.mjs
```

GitHub's Native Gleam Dual Runtime pull-request CI already executes the complete `host/*.test.mjs` suite in JavaScript mode, Gleam's dual-target tests, and packaging smoke tests.

## Safety boundaries and next review

The health endpoint is administrative and read-only; it has no stop/resume command and no background scheduler. When leases expire, existing `mesh sweep` remains an explicit operator decision. No automatic requeue or HTTP retries were added. Actual scheduled recovery requires a separately reviewed safety policy, stale receipt fencing, bounded retry rules and fail-closed interlock checks. Verify CI and manually review race/failure scenarios before merging any stacked draft.
