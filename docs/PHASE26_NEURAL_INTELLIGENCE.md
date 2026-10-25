# Phase 26 — Neural Intelligence Integration

## Slice 1: advisory placement engine

The new `host/phase26-placement.mjs` exports `evaluatePlacement(job, workers, options)`.
It consumes bounded, explicit worker telemetry and returns a deterministic, read-only
placement proposal. It does not claim jobs, execute actions, open sockets, or write state.

Only approved, connected workers with a valid lease, an enabled run interlock,
fresh telemetry, and all required capabilities are considered. Load and queue depth
determine rank, with worker ID as a stable tie-breaker. Duplicate IDs are ignored.

**Operator approval remains mandatory.** The existing coordinator must recheck
authorization, lease fencing, job state and idempotency at claim time; advisory
placement is never sufficient evidence to dispatch. Do not expose the proposed
worker as a confirmed assignment in the UI.

### Local verification

```sh
cd cores/gleam
node --test host/phase26-placement.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
```

These commands have not been run by this GitHub-only change. No Hostinger deployment,
Mac mini onboarding, production telemetry feed, or UI wiring is claimed.

### Next integration slice

1. Inspect the coordinator's current mesh status schema and telemetry source.
2. Add a read-only API adapter for real worker metrics (no fabricated values).
3. Wire a command-center panel to that API with offline/stale indicators.
4. Integrate proposals with coordinator authorization and replay/fencing tests.
5. Validate locally before considering any deployment.
