# ELDRITCH Phase 22 — authenticated worker capacity hints and admission

Phase 22 adds real **aggregate OS telemetry** to the existing authenticated worker heartbeat route. It limits claims on workers reporting extreme pressure without adding any new kinds of executable tasks or compromising the existing idempotent lease-reconnect path.

## What is measured

A Node 20+ worker samples aggregate counters from built-in `node:os` only:

- Platform family (`linux`, `darwin`, `win32`, `other`)
- Logical available CPUs (1–512)
- Total and free RAM (MiB, bounded to 16 TiB)
- One-minute OS load average normalized by available logical cores (expressed in thousandths); `null` for Windows, where Node does not expose it

These fields are **not CPU utilization percentage** or cache-adjusted available RAM. They are not process- or machine-level identification; workers never report their hostname, IP, environment, commands, serial numbers, tokens or other programs. An authorized worker can still send misleading self-reported data: **bearer-token authentication proves worker authorization, not hardware attestation**.

## Authenticated transport

Existing `POST /api/v1/mesh/heartbeat` remains the only write endpoint for telemetry. The existing **worker ID and 64-character bearer credential** are checked *before* processing any worker-reported capacity data. The request body accepts only `{}` for legacy clients or `{ "telemetry": { ... six allowlisted fields ... } }` for current clients; unknown keys, non-finite values, out-of-range quantities, invalid platforms and attempts to impersonate another worker are rejected.

Reports are normalized and stored **inside the existing atomic mesh ledger**, scoped to the authenticated worker ID with a coordinator-side reception timestamp. They are bounded snapshots, not a long-term history. The schema is verified on every ledger read. No heartbeat bearer token or full work payload is included in read-only reports.

## Admission behavior

The coordinator first handles existing live leases **before** checking a worker's capacity. A reconnecting worker always receives the same original lease receipt, even while its latest reported capacity is pressured. For a *new* claim, the coordinator applies Phase 21's operator-configured capability and sample/text limits, plus the following conservative capacity gates when data is fresh:

- **Memory pressure:** under 64 MiB of OS-reported free RAM
- **Load pressure (non-Windows):** one-minute normalized OS load greater than 4.0 per core
- **Freshness:** latest telemetry received no more than 90 seconds ago

If measured capacity is pressured, no *new* lease is assigned to that worker. Existing pending jobs, worker tokens, retry/backoff rules, and ownership fences are untouched; another compatible available worker may claim them. A worker with stale telemetry, clock skew or **no telemetry at all** retains Phase 21's legacy claim behavior, avoiding deadlock after an old-client/collector failure. This is a **conservative advisory admission policy**, not reliable CPU scheduling or RAM reservation across different machines.

On Windows, load cannot be measured using this Node API and only the memory threshold can act as a pressure gate.

## Inspection

```sh
cd cores/gleam
node host/cli.mjs mesh capacity
```

The read-only report shows worker liveness, recent/stale/absent measurements, capability admission status, and a bounded summary of ready jobs: routable, under measured pressure, unsupported by all enabled worker profiles, or waiting for a compatible available worker. It never polls or provisions machines, stores a device identifier, schedules a task, or performs recovery. The output is only a single-coordinator observation and has **no cross-machine atomic reservation**.

Existing workers using `{}` heartbeats remain compatible without migration. The Phase 16 **single 10,223-line `.mjs` source file is unchanged**.

## Tests and limits

Tests cover bounded metrics, UTF-8/JSON rejection, authenticated and unauthenticated loopback HTTP requests, old `{}` heartbeats, paused/pressure worker decisions, stale telemetry compatibility, restarted coordinator reads, tamper detection, and preservation of the original lease on reconnect.

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase22-worker-telemetry.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

Phase 22 is a stacked **draft** based on Phase 21. No external worker is deployed, no application is merged into `main`, and there is no unattended automation, AI model execution, new network permission, or distributed consensus.
