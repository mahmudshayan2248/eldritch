# ELDRITCH Phase 20 — failure diagnostics and bounded workflow lease recovery

Phase 20 extends the already durable, owner-approved Phase 18/19 workflow coordinator. All recovery remains **explicit**, single-host, and scoped to leases that have actually expired. No background scheduler, new worker credentials, model inference, shell commands, arbitrary network actions, global retries, or automatic workflow reruns are enabled.

## Read-only failure triage

```sh
cd cores/gleam
node host/cli.mjs mesh workflow diagnose MY-WORKFLOW-ID
```

The command reconstructs current authoritative mesh and archived terminal job state, verifies both Phase 19 checkpoints and Phase 20 recovery receipts (if present), and reports per-node:

- `expired-lease-recoverable` with its fence and expiry
- `active-worker-lease` (not safe to recover)
- `retry-backoff` / `retry-ready` (handled by existing bounded worker retry policy)
- `dead-letter-operator-review`, `cancelled-operator-review`, and `blocked-by-dependency`
- `completed`, `queued-for-worker`, and `await-operator-dispatch`

The report includes historical checkpoint staleness relative to newer workflow dispatch ticks, safety mode and a bounded list of recoverable nodes. It does **not** leak worker authorization tokens or include original work payloads, and does not mutate the ledger.

## Explicit recovery

After reviewing the diagnosis, an authorized operator can request:

```sh
node host/cli.mjs mesh workflow recover-expired MY-WORKFLOW-ID RECOVER_EXPIRED_WORKFLOW_LEASES 4
node host/cli.mjs mesh workflow recoveries MY-WORKFLOW-ID
```

The constant acknowledgement shows operator intent. It is **not** an authentication secret; never expose this CLI to untrusted accounts.

Recovery is performed only while ELDRITCH is **running**. It targets **at most 4 expired live leases belonging to that workflow** and uses the mesh's existing `revoke` fencing logic under its exclusive file lock. An old worker's completion receipt remains stale after the fence increases. A reclaimed attempt returns to the existing pending/backoff queue unless the mesh's three-attempt limit has been reached; such a job becomes `dead` and cannot be revived automatically.

Important invariants:

- **No new jobs or worker assignments** are generated. Existing idempotency keys, task dependencies, and policy limits are preserved.
- No active, nonexpired lease, healthy job, cancelled job, completed job, dead letter, or unrelated workflow job is touched.
- Audit and receipt capacity is reserved before any revocation so a batch either commits fully or fails without partial changes.
- Recovery is strictly scoped to the existing mesh and does not make distributed consistency or physical host failover claims.
- Every successful nonempty recovery adds an audit-linked SHA-256 receipt (max 64 total) detailing job IDs, old/new fences, terminal outcomes, workflow digest and previous-receipt hash. It never includes lease bearer IDs, worker tokens or job payloads.
- A missing required receipt, broken hash chain, forged job fence, missing audit anchor, or malformed recovery count **fails closed on ledger load**.
- Two crash drills inject `SIGKILL` before/after the existing atomic ledger rename. This tests process crash consistency, not sudden physical power loss.

The previous Phase 19 checkpoints remain independently verified and **are never restored over newer live state**. The Phase 16 single 10,223-line ES module remains unchanged. Everything is a stacked draft, with no merge into `main` or production deployment.

## Verification

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase19-workflow-checkpoints.test.mjs host/phase20-workflow-recovery.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

CI covers both native Gleam targets, Node integration, loopback failure drills and release packaging. GitHub CI passing is a prerequisite for further review; no real worker infrastructure is automatically started.
