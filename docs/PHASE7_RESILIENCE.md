# ELDRITCH Phase 7 — Operational Resilience

**Status:** Implemented and CI-tested as a private prototype on
`feature/phase7-resilience`. The branch includes Phases 1–6. No
Hostinger deployment, live Mac mini network connection, physical
power-loss test, or real hosting attestation has been performed.

The aim is to make an already sophisticated program safe to **stop,
inspect, back up, restore, and resume**. This phase deliberately adds
operational control instead of installing more languages or AI models.

## 1. What actually changed

- A durable safety interlock with three modes: `running`, `paused`,
  and `emergency`.
- Authenticated operator control from local CLI; HTTP admin can issue
  **emergency stop or pause only**, not remote resume.
- Immediate fencing of all active distributed worker leases when a stop
  is engaged. The old worker receipts cannot silently complete later.
- A separate explicit `RESUME_ELDRITCH` confirmation, including
  read-only health checks **and another lease revocation** before new work
  is allowed.
- Typed Gleam and Node work remain independent of model availability.
  The interlock is checked around perception, heartbeats, rule
  scheduling/execution, experiment promotion, worker claims/results and
  the optional Ollama adapter.
- A bounded, durable aggregate metrics file (`operational-metrics.json`)
  records meaningful processing cycles, successes and failures without
  raw prompts, tokens, source URLs or private observations.
- A read-only system doctor for the identity, journal, memory,
  sources, rule/task queue, mesh, evolution, optional AI and available
  filesystem space.
- A **fail-closed Hostinger preflight** requiring explicit operator
  verification of private persistent storage, TLS, a single writer,
  scheduled execution and a strong control-plane token.
- Safety audit records are hash chained to detect accidental or
  unsophisticated modification. There is no independently signed
  audit service or hardware root of trust.
- Safety state, aggregate metrics, and all prior durable core files
  remain inside verified backup snapshots.

## 2. First test: local only

Stop any older `node host/cli.mjs run` process with Ctrl+C.

```bash
cd ~/Desktop/eldritch-native
git fetch origin
git switch feature/phase7-resilience
git pull --ff-only origin feature/phase7-resilience

cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs init
node host/cli.mjs ops doctor
node host/cli.mjs ops status
node host/cli.mjs ops metrics
```

The first `init` migrates an existing Phase 1–6 identity without
changing its ID or journal. New state is attached to the identity using
a durable `resilienceRequired` flag. If this required safety-state
file later goes missing, startup **fails closed** instead of quietly
resetting the safety switch to running.

## 3. Pause, emergency stop and recovery

Non-emergency maintenance pause:

```bash
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs ops status
node host/cli.mjs cycle
```

The cycle is reported as skipped. It does not start new autonomous
work while paused. Direct mutations such as `tick`,
`behavior execute` and `mesh enqueue-text` are rejected.

Emergency stop:

```bash
node host/cli.mjs ops emergency EMERGENCY_STOP_ELDRITCH
node host/cli.mjs ops doctor
node host/cli.mjs ops audit
```

This persists the stop state and fences any previously leased jobs.
If a worker was disconnected in the middle of a computation, its old
result will be rejected, even if it retries after the system resumes.

To resume deliberately after understanding and resolving the issue:

```bash
node host/cli.mjs ops doctor
node host/cli.mjs ops resume RESUME_ELDRITCH
node host/cli.mjs ops status
```

Resumption requires passing the core data, storage and health checks.
The system revokes any lingering leases *before* clearing the stop.
Backups, inspection and safe operator recovery remain available while
the system is stopped. The worker **heartbeat for diagnostics** and
some read-only or safety-oriented administrative operations remain
permitted; emergency stop is **not** an operating-system process kill,
power disconnect or network firewall rule.

**Do not edit `resilience-state.json` by hand.** A missing, corrupt,
or audit-inconsistent safety document must be recovered from an
independently verified snapshot. There is no automatic fail-open reset.
The bounded active audit reserves its final slot for emergency stop. While
paused or in emergency mode, `ops archive-audit ARCHIVE_RESILIENCE_AUDIT`
retains the audit in the same atomic safety document and frees active slots.
It preserves mode and total revision; resumption still requires the normal
manual diagnostic/fencing procedure. `ops archives` verifies retained history
before reporting summaries. Retention is capped at 16 archives; at that limit
archival fails closed. Existing backups include retained archives.

### Crash-recovery safety

The stop state is written before leased work is revoked. If the
coordinator crashes between those two steps, the interlock remains
stopped. Running the stop command again retries fencing. On resume,
outstanding leases are revoked once more, so the previous generation
of leases cannot be revived. Changes across `resilience-state.json`
and `mesh-state.json` are NOT an atomic multi-file transaction; this
ordering is designed to fail closed for the allowed pure workloads.
A future transactional coordinator is required for higher guarantees.

## 4. Diagnostics and counters

```bash
node host/cli.mjs ops doctor
node host/cli.mjs ops metrics
node host/cli.mjs mesh status
node host/cli.mjs ai status
node host/cli.mjs backup ./eldritch-phase7-backup
node host/cli.mjs backup verify ./eldritch-phase7-backup
```

`doctor` checks startup preconditions, the saved identity/journal,
active emergency mode, approved source list, memory capacity, task
queue, worker ledger, evolution config, optional AI, metrics and disk
availability. **A successful local doctor report is not evidence of
internet availability or Hostinger suitability.**

The metrics file records only aggregate data and is updated for cycles
where actual work occurred (or a non-stop failure happened), rather
than performing constant five-second disk writes during idle time.

## 5. Authenticated HTTP operations

The Node control-plane endpoint `GET /health` remains a public
minimal **liveness** response. It can return 200 even in emergency
mode: it means the process is alive, not that tasks are being accepted.

The following routes require the existing, separate admin bearer token:

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/v1/ops/status` | Interlock state and revision |
| GET | `/api/v1/ops/doctor` | Read-only subsystem diagnostics |
| GET | `/api/v1/ops/metrics` | Aggregate processing counters |
| GET | `/api/v1/ops/preflight` | Hosting preflight results |
| GET | `/api/v1/ops/ready` | HTTP 200 only when healthy and running, else 503 |
| POST | `/api/v1/ops/stop` | Explicit pause/emergency action with full acknowledgement |

Remote worker tokens CANNOT invoke these admin routes. HTTP provides
no `resume` endpoint; resumption requires operator access to the
trusted local coordinator CLI.

Worker-only `claim`, `renew`, `complete` and `fail` calls return
a blocked response during stop. Worker heartbeat may continue to help
operators identify connected machines.

## 6. Hostinger preflight: strict candidate check, NOT live proof

Start with the compiled host package:

```bash
gleam build --target javascript
node scripts/prepare-hostinger.mjs
```

The generated `dist/hostinger/.env.example` now defaults to
`ELDRITCH_NATIVE_WEB_MODE=0`, loopback binding, an empty admin token
and **all deployment attestations disabled**.

On an appropriately secured target environment, the operator must
independently verify:

1. An absolute, writable **private** data directory outside
   `public_html` which persists after restarts, rebuilds and deploys.
2. Managed HTTPS termination between the outside worker and the
   coordinator, including certificate validation.
3. That ONLY ONE coordinator can write canonical state, and all
   scheduled tasks address the same private state, not copied instances.
4. That Node 20+ and the hosting provider's permitted cron/process
   limits support the intended bounded cycles.
5. That the admin secret is generated independently and held in
   protected hosting configuration, never committed to GitHub.

After those manual checks, mark each attestation in **private server
environment settings**, not in the repository:

```text
ELDRITCH_HOSTING_PERSISTENCE_VERIFIED=1
ELDRITCH_HOSTING_TLS_VERIFIED=1
ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED=1
ELDRITCH_HOSTING_CRON_VERIFIED=1
ELDRITCH_NATIVE_WEB_MODE=1
ELDRITCH_NATIVE_HOST=0.0.0.0
ELDRITCH_NATIVE_DATA=/absolute/private/persistent/eldritch
ELDRITCH_NATIVE_TOKEN=<operator-generated-64-or-more-character-secret>
```

**Those are examples, not verified facts.** Do not copy the placeholder
path or secret literally. Run:

```bash
node host/cli.mjs ops preflight
```

The preflight checks local permissions, absolute/private path shape,
token strength, configured mode, subsystem diagnostics and those
operator attestations. If any check fails, externally bound
`node host/cli.mjs serve` refuses startup.

`passed: true` is still ONLY a programmatic candidate readiness
result. The response explicitly states
`actualRemoteDeploymentVerified: false` and `attestationOnly: true`.
It **cannot** confirm the truth of a checkbox or inspect Hostinger's
real storage behavior automatically.

A shared filesystem lock is single-host only. Deploying two independent
coordinators against the same files, even if each has a working
`node` executable, is not safe. Before true active-active service,
migrate the queue and interlock into transactional storage with durable
fencing/lease semantics.

## 7. Tests and important limitations

GitHub Actions runs JavaScript and Erlang Gleam checks, Node unit and
HTTP integration tests, backup verification, pause/resume smoke tests
and a packaged Node distribution smoke test.

This phase is **not** a certification of production safety. In
particular:

- A coordinator crash or Hostinger outage still interrupts service.
- A safety stop is an application-level gate, not a physical disconnect.
- Cross-file writes and backups are not globally transactional.
- The emergency audit chain is stored next to the writable local data;
  it is not an immutable third-party log.
- The parent directories of the data path require separate OS-level
  access controls.
- Real Windows Mac mini networking, Hostinger disk persistence, app
  restart behavior, cron restrictions, and simulated outages on
  separate physical computers remain untested.
- Continuous real-world inference/AI is deliberately not activated.

**Next operational milestone:** conduct real-device integration and
Hostinger persistence validation before merging the feature branches
into the stable `main` branch.
