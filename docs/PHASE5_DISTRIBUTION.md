# ELDRITCH Phase 5 — Distributed Nervous System

**Status:** Implemented on the private branch `feature/phase5-distribution`.
The implementation is tested using separate simulated worker identities and
real HTTP loopback connections. **The physical Mac mini has not been connected,
the application has not been deployed to Hostinger, and no claim is made of
a continuously running multi-host cluster.**

## What Phase 5 actually adds

- A single authoritative coordinator using an atomic, durable, private
  `mesh-state.json` ledger with job attempts and worker registrations.
- Up to 16 individually authenticated worker identities. A 256-bit random
  worker token is shown **only when provisioned**; the coordinator saves
  only its SHA-256 digest. Worker credentials cannot administer ELDRITCH.
- Up to 256 bounded, idempotently keyed jobs.
- Single-owner 60-second leases with unique receipt IDs and increasing
  **fencing numbers**. An expired, cancelled, or disabled worker cannot
  submit a stale result.
- At-least-once job delivery, with exponential backoff, a maximum of three
  attempts, dead-letter status and cancellation.
- Worker heartbeats, last-seen timestamps, online/offline classification,
  bounded coordinator-side audit records and queue health counters.
- A Node 20+ worker client that can operate on Windows, macOS, or Linux,
  using HTTPS except for loopback-only local development.
- Claim retries are reconnect-safe: while a worker's lease is live, a
  repeated claim returns the same lease receipt instead of assigning a second
  job. This covers a response lost after commit without weakening fencing.
- A short-lived coordinator-local fallback executor for scheduled hosting
  when the Mac mini is offline.
- Verified SHA-256 snapshot manifests and read-only restore-drill checks.

**No remote shell, plugin execution, user-authored program execution, code
self-modification or permission expansion.** Jobs may perform only two
pure, deterministic workloads: bounded UTF-8 text statistics and bounded
numeric samples. Worker results are recomputed and verified by the
coordinator. This verifies worker output but means the current small jobs
are a *distributed reliability demonstration*, not substantial compute
offloading. Heavy distributed compute requires additional verified
algorithms and resource controls.

## Architecture

```text
                  Public HTTPS reverse proxy (future)
                                   |
                         [single coordinator]
                         Node + compiled Gleam
                    trusted coordinator state ledger
                         private/persistent disk
                          /             \
              scoped HTTPS           trusted local
              worker token           cron fallback
                   |                       |
           optional Mac mini          host-local worker
            Windows / Node             tiny safe jobs
               offline/retry                 |
                   \_______________________/
                         fenced, idempotent
                            job receipts
```

**Only one coordinator process/storage authority may write the ledger.**
The existing filesystem lock only coordinates processes sharing the same
local filesystem with trustworthy exclusive-create semantics. It is *not*
a network distributed lock. DO NOT share `mesh-state.json` between
separate Hostinger instances, NFS hosts or independent cloud servers.
Move to a transactional database with row-level concurrency and fencing
before running multiple coordinators.

## Start and test locally

Stop any older `node host/cli.mjs run` process (Ctrl+C).
From your Mac, inside the repository:

```bash
cd ~/Desktop/eldritch-native
git fetch origin
git switch feature/phase5-distribution
git pull --ff-only origin feature/phase5-distribution

cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs mesh status
```

These commands do not expose a public port or connect any new computer.

## Provision one worker

```bash
node host/cli.mjs mesh provision mac-mini-01
node host/cli.mjs mesh workers
```

Save the returned 64-character hexadecimal **worker token securely**.
It is not a GitHub credential and is not the coordinator's admin token.
Do not put it into a repository, screenshot, ticket, log or public
web page. Only the hash is stored by the coordinator. To revoke access:

```bash
node host/cli.mjs mesh disable mac-mini-01
```

Disabling immediately invalidates the worker and revokes any outstanding
leases. To issue a replacement credential, provision a new worker ID.

## Submit bounded jobs

```bash
node host/cli.mjs mesh enqueue-text demo:1 "First verified distributed text analysis"
node host/cli.mjs mesh enqueue-numbers demo:2 2,4,6,8,10
node host/cli.mjs mesh jobs
node host/cli.mjs mesh status
```

Providing a duplicate idempotency key with identical content returns the
original job. Reusing the same key with different content is rejected.

To selectively enqueue previous source-attributed observations from
Phase 2, run:

```bash
node host/cli.mjs mesh seed-memory 5
```

This **explicitly** sends the text of up to five memory observations to
authorized workers when they claim their jobs. Do not seed confidential
observations without consent and a suitable trusted deployment.

## Start a local coordinator for a loopback-only test

The control-plane admin token must be distinct from each worker token.

```bash
export ELDRITCH_NATIVE_TOKEN="$(openssl rand -hex 32)"
node host/cli.mjs serve
```

Leave the first Terminal window open. It listens on
`127.0.0.1:8766` by default. If you close it, existing jobs remain
in the private ledger and workers retry when the coordinator is reachable.

Open another Terminal. Define the worker identity and the token you
received during provisioning:

```bash
cd ~/Desktop/eldritch-native/cores/gleam
export ELDRITCH_COORDINATOR_URL="http://127.0.0.1:8766"
export ELDRITCH_WORKER_ID="mac-mini-01"
export ELDRITCH_WORKER_TOKEN="PASTE_PRIVATE_WORKER_TOKEN_HERE"
node host/worker.mjs once
```

The worker issues a heartbeat, leases at most one job, runs its allowlisted
task, and submits a fenced result before exiting. Use
`node host/worker.mjs run` to poll continuously, with default 15-second
interval, until Ctrl+C.

Only HTTP on **loopback** is accepted. Remote worker traffic must use
`https://` with a valid certificate. Redirects are rejected.

The worker enforces the 128 KiB response limit while streaming and cancels
oversized bodies. Claim replies must contain a valid coordinator timestamp
and explicit job/null payload. Live leases require bounded identifiers,
positive fences and expiry within the protocol's 60-second maximum relative
to coordinator time. Completion is reported only after an acknowledgement
for the exact job in `done` state. Polling waits release cancellation listeners
on every timeout, avoiding listener accumulation during long operation.

## Optional remote Windows Mac mini worker

Once the coordinator is hosted securely, copy the compiled package
`dist/hostinger/` to the Mac mini (or obtain the matching verified build
from your private repository), install Node 20 or newer, and configure
the worker-specific variables in **PowerShell**:

```powershell
$env:ELDRITCH_COORDINATOR_URL = "https://YOUR_PRIVATE_COORDINATOR_HOST"
$env:ELDRITCH_WORKER_ID = "mac-mini-01"
$env:ELDRITCH_WORKER_TOKEN = "PASTE_PRIVATE_WORKER_TOKEN_HERE"
node host/worker.mjs once
```

Once verified, replace `once` with `run` for continuous best-effort
operation. Schedule it with Windows Task Scheduler only if you want
automatic startup. The machine can disconnect safely; unacknowledged
jobs wait for expiry and are offered again with new fencing numbers.
No SSH exposure or reverse tunnel is required for **outbound HTTPS**
worker polling.

For long-running jobs in a future version, agents will need a robust
lease-renewal loop. This prototype's workloads are deliberately tiny.

## Hostinger Business shared hosting

A tested candidate distribution is produced locally:

```bash
cd cores/gleam
gleam build --target javascript
node scripts/prepare-hostinger.mjs
```

The output `dist/hostinger` includes the compiled Gleam JavaScript
core, coordinator host modules, and portable worker code. Gleam/Erlang
compilers are not required on the hosting server.

**DO NOT DEPLOY CANONICAL STATE YET** until you verify:
1. The managed Node app can serve a long-lived HTTPS endpoint via
   Hostinger's reverse proxy with strong private admin authentication.
2. `ELDRITCH_NATIVE_DATA` uses an absolute private directory outside
   the public web root, and the directory survives application restarts,
   rebuilds and redeployments.
3. The Node web process and scheduled tasks, if separately managed,
   actually see the **same** state files and honor the same exclusive lock.
   If not, do not run them concurrently as one coordinator.
4. Shared hosting CPU, memory, process limits and cron policies permit
   the intended workload. The web app may sleep or restart.
5. HTTPS is always enforced. The coordinator's external bind requires
   `ELDRITCH_NATIVE_WEB_MODE=1`,
   `ELDRITCH_NATIVE_HOST=0.0.0.0`, and a strong
   `ELDRITCH_NATIVE_TOKEN`. The provider must provide TLS at the edge.
6. The supported database path and concurrency guarantee are verified.
   For real multi-host coordinator writes use transactional MySQL or
   PostgreSQL before deploying, not a shared JSON file.

**No Hostinger deployment or verification has been performed.**

### Local fallback when the Mac mini goes offline

After provisioning a trusted coordinator-local identity:

```bash
node host/cli.mjs mesh provision host-local
node host/cli.mjs mesh local-once host-local
```

The second command is synchronous, bounded and cron-friendly. It
processes only one small pending task and exits, so the Mac mini does
not need to be online to finish every task. This command requires
filesystem/admin access to the single coordinator's private state.
It does NOT need or accept a remote worker credential.

Do not run a second coordinator or a cron local worker against a
different copy of the queue. Set a suitably low cron frequency based
on actual Hostinger limits and restore-test your state before enabling it.

## Backup and restore integrity

```bash
node host/cli.mjs backup ./eldritch-backup-2026
node host/cli.mjs backup verify ./eldritch-backup-2026
```

The snapshot is created with a private manifest containing per-file
SHA-256 and a whole-snapshot root digest. The verification reads the
backup *in place* and checks the essential identity, journal and
heartbeat files. It does **not** restore over a live installation.
For a full restore rehearsal, copy the verified snapshot into a
separate fresh data directory and run read-only commands there.

The snapshot contains **hashed worker credentials**, event history,
saved observation texts and configs; treat backups as private data.
Integrity hashes do not provide authentication against an attacker
who can rewrite both the snapshot and its manifest. Use secure separate
storage and consider signed manifests for later versions.

## Recovery and limitations

After a successful mesh mutation, identity records `meshRequired: true`.
A missing ledger then fails closed; restore the identity and ledger together
from a verified snapshot. Existing unbound identities bind on their next
successful mutation. Corrupt ledgers are never silently replaced.

For mesh audit capacity recovery, pause first, then run:

```bash
node host/cli.mjs mesh archive-audit ARCHIVE_MESH_AUDIT
```

The operation retains the old audit inside `mesh-state.json`, hash chains the
archives and links the new active audit to the latest archive. Jobs, worker
credentials, results and idempotency keys remain present. Existing snapshot
and restore procedures include the complete document. At most 16 archives
are retained; further archival fails closed. This does not archive the
separate resilience audit or free job capacity. Local hashes detect corruption
but cannot authenticate against someone able to rewrite all state and hashes.

Workers retry ambiguous completion transport failure once after 100ms with
the same receipt/result. A committed completion returns `duplicate: true`.
HTTP denials and invalid acknowledgements are not retried. A worker process
crash recovery can be enabled with an absolute private `ELDRITCH_WORKER_DATA`
directory. The worker persists one validated completion before sending it,
replays it before claiming more work, and atomically clears it after a valid
acknowledgement. The outbox binds worker ID and coordinator URL and contains
job data/results but no token. Keep it private and persistent. An expired,
disabled or emergency-fenced receipt stays pending on rejection; operator
inspection and an explicit recovery procedure are required before new work.
Changing the URL or identity without resolving the outbox fails closed.

- Job lease: 60 seconds; max attempts: 3; exponential retry delay
  2, 4, then 8 seconds (up to a configured ceiling).
- Jobs are **at least once**, not exactly once. Fencing and coordinator
  verification prevent stale completion, but future tasks with external
  side effects must use transactional idempotency.
- A worker is considered offline if its last authenticated heartbeat is
  over 90 seconds old. This is diagnostic, not a guarantee of failure.
- Repeated failed jobs become `dead` and remain visible for operator
  inspection; they are not silently requeued forever.
- A lost coordinator cannot accept workers until restarted. Workers
  continue retrying; they do not autonomously invent a new authority.
- Manual queue cancellation invalidates outstanding receipts.
- Audits are locally hash chained and bounded. They are not signed
  with a hardware-protected key and are not externally immutable.
- Disk/symlink/backup verification tests are automated, but no real
  cross-device throughput, power-loss or security-penetration test has
  yet been conducted.
- High-volume queue operations, large records and cross-host storage
  require a transactional database and durable event bus in a later
  deployment revision.

## Status commands

```bash
node host/cli.mjs mesh status
node host/cli.mjs mesh workers
node host/cli.mjs mesh jobs
node host/cli.mjs mesh audit
node host/cli.mjs mesh sweep
node host/cli.mjs mesh cancel JOB_ID
```

Authenticated admin endpoints:
`GET /api/v1/mesh/status`, `/workers`, `/jobs`, `/audit`.
Scoped worker-only POST endpoints:
`/api/v1/mesh/heartbeat`, `/claim`, `/renew`, `/complete`,
`/fail`.

**Phase 6** is optional local AI integration only after
measuring concrete capability gaps. Additional production hardening,
transactional database migration and real hardware onboarding should
precede any AI connector or public deployment.
