# Phase 12 — bounded worker transport fault-injection matrix

This phase adds deterministic **loopback-only** regression tests for the existing single-coordinator mesh. It does not add a new autonomy capability, deploy workers, or change the wire protocol.

## Test scenarios

| Injected condition | Expected safe behavior |
| --- | --- |
| Claim is committed but the HTTP response disappears | On reconnect, same worker receives its live fenced lease; one attempt and one completion |
| Completion request never reaches coordinator (two bounded retry attempts) | Worker-local outbox retains verified result; subsequent replay commits once |
| Coordinator commits completion but two HTTP responses disappear | Duplicate fenced completion is idempotent; subsequent outbox replay clears pending record without extra completion credit |
| Original worker's completion is partitioned through lease expiry | Sweep fences old lease, second worker claims after backoff, old completion is rejected |
| Operator enables emergency stop after failover | No new claims; authorized read-only receipt inspection can reconcile old worker's stale outbox explicitly |

Tests use disposable directories, an ephemeral loopback HTTP server, two virtual owner-controlled workers and the existing implementation of `workOnce`, `reconcileCompletion`, `claimJob`, `finishJob`, and `sweepExpired`.

## Run

From the checkout root:

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase12-fault-injection.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

The repository's **Native Gleam Dual Runtime** pull-request workflow includes `node --test host/*.test.mjs`, so the matrix belongs to the existing CI coverage.

## Trust and operational boundaries

- The coordinator remains a **single-host** durable file ledger, not multi-host consensus or a distributed transaction.
- The tests simulate transport failure by dropping client-visible responses or client requests. They are **not** physical NIC outage, OS crash, disk power-loss, host failover, or multi-datacenter proof.
- All executed work is the current allowlisted deterministic numeric profile. No shell access, web crawling, self-modification or general-purpose code execution is enabled.
- A stored completion can be retried when the response is uncertain. A **stale** or revoked completion is **not** executed again: explicit read-only receipt reconciliation is required.
- Do not merge the stacked draft until Phase 11, Phase 10 dependency PRs, CI and manual review pass. No worker credentials or production data are required.
