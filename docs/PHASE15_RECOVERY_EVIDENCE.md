# Phase 15 — Atomic recovery receipts and crash-interruption drills

This phase extends the **disabled-by-default** Phase 14 recovery schedule on the single-coordinator, durable ELDRITCH mesh. It adds evidence and verification, not a new autonomous scheduler or production deployment.

## New recovery evidence

Each accepted `mesh recovery tick RUN_SCHEDULED_MESH_RECOVERY` writes one compact receipt **in the same atomic `mesh-state.json` commit** as expired-lease fencing, schedule cooldown/counters, and the pre-existing mesh audit.

The receipt contains timestamp, recovered count, remaining expired count, configured interval/batch quota, SHA-256 digest of the *pre-revocation* job identifiers and fences, and previous-receipt hash. The associated `scheduled-recovery-tick` audit event records the receipt hash. Read operations verify the SHA-256 chain and audit linkage, including archived mesh audit pages.

```sh
cd cores/gleam
node host/cli.mjs mesh recovery status
node host/cli.mjs mesh recovery plan
node host/cli.mjs mesh recovery receipts 20
```

Receipt inspection is read-only. Receipts are bounded at **64**; reaching capacity blocks new ticks before touching a lease. Recovery never assigns a worker, renews a lease, enables itself, clears an emergency stop, or alters external hosts. Skipped ticks due to cooldown do not append a receipt; successful zero-work ticks do, as explicit durable evidence of the invocation. Old Phase 14 ledgers without receipts remain compatible until their first Phase 15 recovery tick.

## Crash and consistency tests

`host/phase15-recovery-evidence.test.mjs` simulates `SIGKILL` **immediately before and immediately after** atomic mesh-ledger rename in a disposable child process. It asserts:

- Before rename: original lease and counters remain untouched; a future tick can recover once.
- After rename: full receipt, audit and fenced release remain present; replay in cooldown does not double-count.
- Recovered old worker receipt cannot finish the job; another explicitly claiming worker completes with a higher fence.
- Receipts remain verifiable when the existing mesh audit is archived.
- Audit/receipt tampering is rejected rather than reported as healthy.
- Optional evidence persists in an existing verified snapshot because it lives within `mesh-state.json`.

The test does **not** establish physical power-loss durability, distributed consensus, remote network failover, or failover between multiple independent coordinators. The internal hash chain cannot protect against an attacker who can rewrite all local evidence and checksums.

## Validation

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase15-recovery-evidence.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

The GitHub Actions pull-request suite must pass both runtime targets and the full Node suite. Do not merge the stacked draft or enable cron until security review of the single-host race model and local operator tests.
