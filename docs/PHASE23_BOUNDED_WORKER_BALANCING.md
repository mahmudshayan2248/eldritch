# Phase 23 — bounded fair worker claims and reliable heartbeats

Phase 23 builds on Phase 22's authenticated worker telemetry and Phase 21's explicit capability allowlists. ELDRITCH is still a **single-coordinator file-ledger runtime**, even when several separate workers connect over HTTPS. No background dispatch daemon, worker provisioning, remote shell, model inference, distributed consensus or physical failover was added.

## Owner-controlled fair claim distribution

The existing worker-initiated `claim` API remains pull-based. A worker's reconnect first recovers its existing fenced lease, exactly as before. Only requests for a **new** lease can be temporarily deferred.

The fair-claim policy is **disabled by default**, so existing worker behavior and deployments are preserved. An operator must pause ELDRITCH and explicitly enable it:

```sh
cd cores/gleam
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh distribution configure enable 1 4000 CONFIGURE_BOUNDED_WORKER_DISTRIBUTION
node host/cli.mjs ops resume RESUME_ELDRITCH
node host/cli.mjs mesh distribution status
```

The first number `maxAhead` (1–16) says how many additional claims a single worker can take ahead of the least-used **online idle compatible** peer before yielding briefly. The second number `graceMs` (0–30,000 ms) is the **maximum delay from the job's ready timestamp** before that worker can claim the job anyway. Each decision is bounded and evaluated inside the coordinator's existing exclusive file lock. There is no job reservation and no automatic assignment: workers must continue polling.

The coordinator considers only **enabled, recently heartbeating, idle workers with matching permitted work type and payload size** and without fresh Phase 22 measured resource pressure. If no such peer exists, the requesting worker immediately proceeds as before. Even when other workers are online, once the grace period expires, a worker may claim the job. The fairness counter is persisted per worker and incremented only upon a committed new claim while distribution is enabled. Disabling does not erase outstanding leases or change their existing idempotency keys.

This is an advisory request-level fairness policy, **not actual CPU utilization balancing**. The Phase 22 telemetry gate still independently applies before the fair-claim check. No worker is forced online, and fair-claim deferral does not create a new job, receipt or worker token.

A policy revision is audit-anchored with a digest and validated on ledger load. Operators can disable the optional policy while paused:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh distribution configure disable 1 0 CONFIGURE_BOUNDED_WORKER_DISTRIBUTION
node host/cli.mjs ops resume RESUME_ELDRITCH
```

## Reliable authenticated heartbeat

Portable workers now retry an **identical, validated aggregate telemetry heartbeat** at most three times when a transient connection loss, abort or timeout prevents delivery of its response. Delays are 75 ms and 150 ms. Both successful and ambiguous commits remain safe to repeat: they only replace the worker's latest capacity sample and last-seen timestamp, not claim or execute work.

A confirmed 400/401/403/423 server response, invalid JSON, malformed schema or other application error **is never retried**. The worker makes **at most one claim request** after a successful heartbeat and no claim request if all heartbeat attempts fail. The existing completion-outbox recovery takes priority over heartbeat/claim, preserving old completion acknowledgements.

## Read-only status

```sh
node host/cli.mjs mesh distribution status
node host/cli.mjs mesh capacity
node host/cli.mjs mesh routing status
```

These reports provide persistent policy revision, per-worker claims since enabling the phase, capacity condition, and queue readiness. They do not mutate the coordinator, inspect machine identifiers, fetch external addresses, or reveal worker credentials.

## Tests

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase23-worker-distribution.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

Isolated regression tests cover unchanged legacy FIFO, opt-in peer fairness, grace-based anti-starvation, offline/pressured peers, audited configuration tamper detection, restart idempotence, stale fenced receipts, heartbeat retry caps, non-retryable authorization failure and the actual portable worker's one-claim behavior.

These tests run against disposable single-host state. They do **not** establish throughput gains on actual Macs or VPSs, real network latency improvements, cryptographic machine attestation, or distributed transaction safety. Phase 16's consolidated **10,223-line JavaScript file is unchanged**. This remains a stacked draft and is not deployed or merged into `main`.
