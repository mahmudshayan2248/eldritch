# ELDRITCH Phase 21 — worker capability inventory and resource-aware routing

Phase 21 adds a bounded **owner-configured capability inventory** and **safe routing** to the existing authenticated single-coordinator mesh. No hardware probing or self-reported hardware autodiscovery is performed; capabilities describe which of the **two existing deterministic work types** a provisioned worker may claim, and how large a payload it is authorized to receive.

## Compatibility

Existing workers with no Phase 21 profile retain their original access to both supported operations under the existing bounded work validator:

- `numeric_profile`: 2–64 finite numerical samples
- `text_analysis`: 1–4096 UTF-8 bytes of text

**No migration of existing workers or jobs is required.** Older workers can continue to claim exactly as before. A profile is an optional additional **restriction**, not authorization to run a new kind of code.

An operator can restrict a worker to `both`, `numeric`, or `text`, with a numerical-sample ceiling (2–64) and text byte ceiling (1–4096). Worker profiles are committed inside the existing atomic mesh ledger, with a monotonically increasing revision and audit-anchored profile digest. The bearer token, worker ID, existing lease fence, and worker credential are unchanged.

## Commands

Initialize the local ELDRITCH coordinator and provision workers using the existing workflow first.

Inspect the approved capabilities and queue state **without writes**:

```sh
cd cores/gleam
node host/cli.mjs mesh routing status
```

Configure an **already provisioned and enabled** worker only while ELDRITCH is paused:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh routing configure worker-a numeric 16 4096 CONFIGURE_WORKER_ROUTING
node host/cli.mjs ops resume RESUME_ELDRITCH
```

The last string explicitly acknowledges an operator action; it **is not authentication**. Never expose this admin CLI to untrusted users.

Configuration is rejected if the worker owns a live lease, the safety interlock is not paused, the profile has unsupported capability labels, its bounds are invalid, or the per-worker revision / timestamp goes backward.

## Routing behavior

Existing authorized worker `claim` requests still first return an identical active lease during reconnect; this is essential to recovery of lost responses. With no active lease, a worker can claim **only a pending, ready job that fits its capability profile**. Among matching jobs, the original FIFO tie breakers (`readyAt`, `createdAt`, `id`) are preserved. An incompatible job stays in the mesh for another capable worker, and is **not cancelled, retried, or dead-lettered** merely because the requesting worker lacks that capability.

Read-only inventory reports:

- Worker `online`, `occupied`, `availableForClaim` flags using coordinator heartbeat freshness; never credentials
- Allowed types and payload ceilings, `owner-configured` versus `legacy-default`
- Number of ready jobs `routable`, `no-compatible-enabled-worker`, or `compatible-worker-unavailable`
- At most 24 ready job summary rows, with counts for remaining rows; no text contents or numeric samples

**Important limitation:** The inventory is derived from owner-configured routing policy and heartbeat state. It does **not** measure real CPU load, RAM pressure, actual machine hardware resources, or across-host consensus. It does not automatically create workers, assign them to machines, or grant capabilities beyond the existing allowlisted work code. The coordinator remains a **single-host transactional file ledger**, even if several authenticated workers connect from other machines.

## Verification

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase21-worker-routing.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

Tests verify legacy compatibility, deterministic capability matching, UTF-8 payload limits, offline/occupied worker diagnostics, paused-only approval, no mutation of active leases, process restart persistence, and fail-closed audit/profile tampering. CI must pass before review or deployment.

Phase 16's **single 10,223-line JavaScript file** remains unchanged. This PR is a stacked **draft** on Phase 20 and nothing is merged into `main` or deployed.
