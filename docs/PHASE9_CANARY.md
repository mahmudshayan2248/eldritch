# ELDRITCH Phase 9 — Controlled Production Canary

**Status:** code and isolated CI integration complete on
`feature/phase9-canary`; no actual Hostinger, domain, production
deployment, or Windows Mac mini has been contacted.

Phase 9 adds an intentionally read-only **external verification client**
that can be run *by the operator* against an ELDRITCH coordinator on a
domain the operator independently controls. Unlike previous simulation
drills, this client can measure actual HTTPS behavior **once a real
coordinator is running**. It does not deploy, install, modify, restart,
pause, or submit jobs to the remote instance.

## What the canary verifies

Only a maximum of **eight fixed, bounded HTTP requests** are sent:

| Endpoint | Authentication | Expected observation |
|---|---|---|
| `GET /health` | none | HTTP 200; ELDRITCH liveness |
| `GET /api/v1/ops/status` | none | HTTP 401; private admin route |
| `GET /api/v1/ops/status` | admin token | HTTP 200; recognized safety mode |
| `GET /api/v1/ops/ready` | admin token | HTTP 200; ready and running |
| `GET /api/v1/status` | admin token | HTTP 200; pre-identified durable organism identity |
| `GET /api/v1/mesh/status` | admin token | HTTP 200; correct single-writer coordinator schema |
| `POST /api/v1/mesh/auth-check` | worker token | HTTP 200; independently authenticated, worker-only identity |
| `GET /api/v1/ops/status` | worker token | HTTP 401; worker credentials do not grant admin access |

The **new worker auth-check route is read-only**. It does not update
last-seen timestamps, claim jobs, renew leases, run workers, execute
actions, or mutate the coordinator ledger.

All requests use a fixed route set, response size capped at 32 KiB,
a 4-second timeout per request, no redirects, no arbitrary URL paths,
and no external port other than HTTPS 443. The CLI never allows
plain HTTP, including loopback; explicit localhost HTTP is available
only to the separately tested code harness.

## Test locally before deploying

```bash
cd ~/Desktop/eldritch-native
git fetch origin
git switch feature/phase9-canary
git pull --ff-only origin feature/phase9-canary

cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
```

The test suite constructs an isolated local Node server, one dedicated
worker credential and a harmless queued task, then verifies all eight
routes without changing its queued job or worker heartbeat state.

## Operator procedure for a real HTTPS coordinator

**Prerequisites:** You must have already verified that the domain
points to your own running ELDRITCH coordinator behind valid HTTPS,
with a private persistent storage directory, an expected organism
identity, an administrator token and a separate scoped worker token.

Set these **locally in your own Terminal**, not in GitHub, the chat,
public web files or shell history shared with others. Examples below
contain placeholders, not actual account information:

```bash
export ELDRITCH_CANARY_URL="https://YOUR_OWN_ELDRITCH_HOST/"
export ELDRITCH_CANARY_EXPECTED_HOST="YOUR_OWN_ELDRITCH_HOST"
export ELDRITCH_CANARY_EXPECTED_IDENTITY="eldritch-YOUR_ACTUAL_ID"
export ELDRITCH_CANARY_ADMIN_TOKEN="YOUR_PRIVATE_ADMIN_TOKEN"
export ELDRITCH_CANARY_WORKER_ID="mac-mini-01"
export ELDRITCH_CANARY_WORKER_TOKEN="YOUR_PRIVATE_WORKER_TOKEN"
export ELDRITCH_CANARY_EVIDENCE_DIR="$HOME/.eldritch-canary-evidence"

node host/cli.mjs canary run
node host/cli.mjs canary history
```

The URL's hostname must exactly match the separately supplied expected
hostname. No credentials, query strings, fragments or arbitrary paths
are allowed in the URL. The admin secret must be 64–256 characters;
worker credentials have the existing 64-hex format.

**Set the variables in the actual terminal session, not in a committed
`.env` file.** Prefer a suitable system secret manager for ongoing
use. Never paste the token values into a bug report.

The run prints sanitized JSON and exits with status **2** if any
required check fails. If a worker credential is missing, the canary
may report six partial results, but **`passed` remains false**.
A paused coordinator can remain alive with `/health` returning 200;
the readiness check fails until it is explicitly resumed.

### Evidence storage

When `ELDRITCH_CANARY_EVIDENCE_DIR` is set, only sanitized scalar
outcomes are appended to `canary-evidence.json` under that private
directory. The ledger rejects public-web-root paths and uses a bounded
local hash chain with a maximum of 96 entries. You can verify it with:

```bash
node host/cli.mjs canary history
```

It records host, time, pass/fail, response status, timings and individual
check outcomes. Full responses, admin credentials and worker credentials
are **not written**. A hash chain detects ordinary local tampering,
but **is not a digital signature or provider attestation**.

The report distinguishes a genuinely executed HTTPS probe from mocked
transports used in automated tests. Even a successful real HTTPS probe
sets `productionDeploymentValidated: false`: a short read-only
observation is not proof of recovery under power loss, of uptime over
time, or of durable provider storage.

## Real worker and failure-recovery verification

A successful Phase 9 canary proves the scoped **worker credential** can
authenticate, not that the physical Mac mini is connected. After the
HTTPS canary succeeds, perform a separate, deliberate test:

1. Provision a dedicated worker identity from the trusted coordinator
   CLI and transfer only its scoped secret to the Windows Mac mini.
2. On the Mac mini, run `node host/worker.mjs once` over verified
   outbound HTTPS after queuing **one** bounded numeric test job.
3. Inspect that exact job's status, result and worker ID from the
   coordinator's trusted CLI.
4. Disconnect its network or stop its worker *during a leased test job*
   in a controlled lab. After lease expiry/backoff, verify the
   second worker or local fallback completes the work.
5. Reconnect the old worker and prove its old fenced lease receipt
   cannot overwrite the accepted result.
6. Record elapsed times, failures, observed host process restarts and
   the Hostinger account's CPU/process/cron constraints.

Do not perform destructive outage drills on a production system with
valuable work; use a separate disposable canary state and verified
backups. The Phase 9 canary itself will **never** cause such failures.

## Hostinger-specific release gate

A successful canary is only **one** release gate. Before declaring
ELDRITCH production-ready you still need:

- actual Hostinger hPanel restarts and redeployments witnessed by an
  operator, with the Phase 8 storage-challenge results;
- real private filesystem persistence outside `public_html`;
- verified Node application uptime/restarts and cron policy in the
  shared-hosting account;
- HTTPS reverse-proxy and admin/worker credential separation tested
  through the real domain;
- isolated backup restoration and off-host backup copies;
- a single writable coordinator authority or a new transactional
  database architecture; and
- real Windows Mac mini reconnection and stale-lease testing.

**No tools in this phase remotely upload code, contact hPanel, create
a DNS record, install Node, restart a real service or change GitHub
`main`.** Those remain explicit operator actions.

## Next engineering direction

After the live canary produces real measurements, prioritize fixing
observed availability or durability blockers rather than simply adding
more fictional "autonomous" phases. For active-active coordinators,
migrate canonical writes from JSON files to a genuinely transactional
storage backend with distributed fencing. Continue to use a model
only for measured, approved gaps that the code cannot address.


## 10. Private canary evidence hardening (remote-only maintenance branch)

An isolated maintenance patch on `assistant/canary-evidence-hardening` adds
fail-closed validation for the Phase 9 local evidence ledger, without touching
the live coordinator, network or production state.

- Every full or partial canary report must preserve the **exact** expected
  six- or eight-check roster and request count; unknown, missing, repeated
  or reordered checks cannot be presented as valid.
- A check marked as passed must have the correct observed HTTP status:
  health/admin/worker-auth/ready/identity/mesh = 200; anonymous/worker
  attempts to access admin status = 401.
- Verified historical records must remain canonical and hash-chain
  consistent; tampered or malformed records are rejected.
- Evidence storage refuses ordinary/symlinked/nonregular files larger than
  256 KiB **before** parsing. Dangling symlinks cannot masquerade as a
  missing ledger.
- Storage root checks both the requested lexical path and resolved
  physical path, preventing an ancestor symlink from hiding a
  `public_html` directory.
- New regression tests use synthetic local reports and isolated temporary
  directories. They never contact a coordinator or touch the organism's
  persistent state.

**No signatures or host attestation were added.** A local hash chain is
corruption evidence, not protection against a privileged adversary that can
rewrite an entire ledger and recalculate hashes.

This patch is intentionally separate from `codex/phase10-integration`:
the GitHub remote branch observed on October 17, 2026 still ends at
`cd34950d`, whereas the operator's latest reported local Phase 10 commit
is `7a812fa`. The local commits must be pushed before work can safely
resume on the latest recovery/retention source. Do not force push or
rebase the operator's unpublished history.
