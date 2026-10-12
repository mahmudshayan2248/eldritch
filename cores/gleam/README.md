# ELDRITCH Native Genesis

**Gleam** is the primary decision/state language in this experimental branch.
The same source code runs on **JavaScript/Node.js** and **Erlang/BEAM**.

No GPU, paid AI API, database server or Docker is required for local tests.

## Install

On macOS with Homebrew:

~~~bash
brew install gleam erlang
cd cores/gleam
gleam test --target javascript
gleam test --target erlang
gleam build --target javascript
~~~

## Run the Node adapter

~~~bash
node host/cli.mjs init
node host/cli.mjs status
node host/cli.mjs tick
node host/cli.mjs run
~~~

The 'run' mode ticks periodically until Ctrl+C; 'tick' executes one
bounded step and exits, making it usable from cron if hosting supports it.

Everything is persisted under `.eldritch-native/` by default, which
is Git-ignored. You can choose another location with `ELDRITCH_NATIVE_DATA`.

## Test persistence and controlled behavior

~~~bash
node host/cli.mjs record heartbeat 3
node host/cli.mjs record discovery 2
node host/cli.mjs events
node host/cli.mjs status
node host/cli.mjs experiment 42
node --test host/runtime.test.mjs
node host/cli.mjs backup ./backup-copy
~~~

The experiment mutates *numeric parameters only*. It does not mutate,
execute, or deploy source code.

## Private control API

~~~bash
export ELDRITCH_NATIVE_TOKEN="$(openssl rand -hex 32)"
node host/cli.mjs serve
~~~

The service listens at `http://127.0.0.1:8766` by default.

~~~bash
curl http://127.0.0.1:8766/health
curl -H "Authorization: Bearer $ELDRITCH_NATIVE_TOKEN" \
  http://127.0.0.1:8766/api/v1/status
~~~

Binding to external IP addresses is disabled in Genesis. The API is
not production-hardened; do not put it directly on the public internet.

## BEAM supervision

The Erlang/OTP adapter demonstrates a supervised worker that calls the
compiled Gleam core. From this directory:

~~~bash
gleam build --target erlang
mkdir -p build/native-otp
erlc -o build/native-otp beam/*.erl
erl -noshell -pa build/dev/erlang/*/ebin -pa build/native-otp \
  -s eldritch_smoke main -s init stop
~~~

The smoke test checks that OTP restarts an intentionally terminated
worker. A full durable BEAM runtime has **not** yet been implemented.

## Compatibility / hosting

Gleam source compiles to JavaScript without needing Gleam installed
on a production Node host. Erlang/OTP needs a compatible BEAM runtime.
Hostinger shared-hosting suitability, background-process lifetime,
cron limitations, and storage durability must be verified before launch.

See [ADR-0001](../../docs/ADR-0001-GLEAM-CORE.md) for architecture.

## Phase 2: authorized perception and durable memory

Phase 2 adds opt-in JSON Feed and GitHub release observations, sourced
content-addressed memory, idempotent change recording, authenticated offline
memory bundles, and a tested package for Hostinger's managed Node.js apps.

**Stop the old `node host/cli.mjs run` process with Ctrl+C before pulling
the updated branch.** Then rebuild Gleam JavaScript and resume.

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs sources add "Gleam releases" \
  https://api.github.com/repos/gleam-lang/gleam/releases github-releases 15
node host/cli.mjs sources list
node host/cli.mjs sources enable SOURCE_ID
node host/cli.mjs cycle
node host/cli.mjs memory list
node host/cli.mjs memory find Gleam
node host/cli.mjs run
~~~

### Hostinger packaging and cron mode

~~~bash
node scripts/prepare-hostinger.mjs
node host/cli.mjs cycle
~~~

The build candidate is written to `dist/hostinger/`. It has passed a
Node.js runtime smoke test on GitHub Actions but **has not been deployed**
to Hostinger. Verify persistent storage and job execution independently.

### Offline memory sharing

Set `ELDRITCH_SYNC_KEY` to the same securely shared secret of at least
32 characters on authorized nodes, then export or import a signed bundle:

~~~bash
node host/cli.mjs sync export ./memory-bundle-01.json
node host/cli.mjs sync import ./memory-bundle-01.json
~~~

Batches contain up to 100 records and export a `nextCursor` for additional
pages. This is not real-time distributed consensus.

See the [full Phase 2 guide](../../docs/PHASE2_PERCEPTION_HOSTINGER.md).


## Phase 4 — Evolution laboratory

The typed Gleam mutation core powers a deterministic, **opt-in** Node
experiment laboratory. No unreviewed production configuration changes,
generated source code, local AI, or network-writing experiments occur.

On `feature/phase4-evolution`:

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs lab status
node host/cli.mjs lab run 13 16
node host/cli.mjs lab list
node host/cli.mjs lab verify EXPERIMENT_ID
node host/cli.mjs lab stage EXPERIMENT_ID
node host/cli.mjs lab shadow EXPERIMENT_ID
node host/cli.mjs lab approve EXPERIMENT_ID I_APPROVE_PROMOTION
node host/cli.mjs lab promote EXPERIMENT_ID PROMOTE_NOW
node host/cli.mjs lab audit
node host/cli.mjs lab rollback ROLLBACK_NOW
~~~

Experiments are deterministic and rerunnable against fixed synthetic
training/held-out datasets; this does **not** validate real-world quality.
The shadow forecast is a read-only workload estimate, not a live canary.
Anomaly threshold currently influences only the simulator; approved
observation intervals and attention budgets influence running code.
Audit, experiment reports, active revision and rollback snapshots live
in the private `evolution-control.json` file.

[Full operating runbook](../../docs/PHASE4_EVOLUTION.md)


## Phase 5 — Authenticated distributed workers

**Single coordinator, multi-worker delivery.** Jobs live in a private
`mesh-state.json` queue under an atomic state lock. Remote Node workers
authenticate using independent 256-bit tokens and claim leased, fenced
bounded analysis jobs. Work is at least once, results are checked at
the coordinator, and expired leases can be retried by another node.

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs mesh provision mac-mini-01
node host/cli.mjs mesh enqueue-text "demo:first" "Approved text to analyze"
node host/cli.mjs mesh status
node host/cli.mjs mesh jobs
~~~

To test entirely on this Mac, start the loopback coordinator in a second
Terminal with a strong `ELDRITCH_NATIVE_TOKEN`:

~~~bash
node host/cli.mjs serve
~~~

Then set `ELDRITCH_COORDINATOR_URL`, `ELDRITCH_WORKER_ID`, and
`ELDRITCH_WORKER_TOKEN` in a separate Terminal and run:

~~~bash
node host/worker.mjs once
~~~

For a trusted coordinator-local cron fallback:

~~~bash
node host/cli.mjs mesh provision host-local
node host/cli.mjs mesh local-once host-local
~~~

Verified snapshots:

~~~bash
node host/cli.mjs backup ./snapshot-new
node host/cli.mjs backup verify ./snapshot-new
~~~

Do not treat file-based locking as a cross-host transactional guarantee.
The physical Windows Mac mini and Hostinger are **not connected yet**.
No live cloud deployment is implied.

[Full Phase 5 operations guide](../../docs/PHASE5_DISTRIBUTION.md)


## Phase 6 — Optional local intelligence (strictly code-first)

This branch retains the typed Gleam organism, event journal, perception,
behavior, evolutionary config and fenced worker network. It additionally
introduces an optional intelligence adapter: the deterministic classifier
runs first; Gleam's typed escalation policy permits local-model assistance
only for approved low-confidence classification requests.

It is **OFF by default**, does not call external AI APIs, and does not
auto-download any model. No AI is involved in scheduled autonomous work.

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs ai gap
node host/cli.mjs ai status
node host/cli.mjs ai classify "Gleam compiler and software tools"
~~~

Only after intentionally installing a compatible Ollama model on the
same computer can you try the opt-in benchmark:

~~~bash
node host/cli.mjs ai configure YOUR_INSTALLED_OLLAMA_MODEL
node host/cli.mjs ai benchmark I_APPROVE_BENCHMARK
node host/cli.mjs ai status
node host/cli.mjs ai enable I_APPROVE_LOCAL_AI
node host/cli.mjs ai classify "Unfamiliar topic"
node host/cli.mjs ai disable
~~~

The benchmark must improve holdout accuracy while preserving training
accuracy; failed evaluation revokes promotion evidence. The adapter is
hardcoded to loopback, limits text/response/tokens/timeout, tracks a daily
quota, trips a circuit breaker after repeated failures and reverts to
deterministic code on an invalid response or local-model outage.

This is classification-only, not an autonomous LLM agent. There is no
remote inference HTTP route or model-powered worker job protocol.

[Complete Phase 6 security and benchmark guide](../../docs/PHASE6_INTELLIGENCE.md)


## Phase 7 — Safety interlock and operational diagnostics

Use this branch for the full Phases 1–7 prototype.
Phase 7 adds a durable emergency-stop mode, worker lease fencing,
manual-only recovery, read-only diagnostics, low-overhead cycle counters,
authenticated HTTP readiness, private-state backups and a hosted
startup preflight.

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs init
node host/cli.mjs ops doctor
node host/cli.mjs ops status
node host/cli.mjs ops metrics
node host/cli.mjs ops preflight
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs cycle
node host/cli.mjs ops resume RESUME_ELDRITCH
~~~

For urgent shutdown of autonomous activity:

~~~bash
node host/cli.mjs ops emergency EMERGENCY_STOP_ELDRITCH
node host/cli.mjs ops audit
~~~

The interlock is persistent and the existing identity is upgraded to
require the safety-state document. If it is lost, **startup fails closed**
rather than silently restarting in running mode. The emergency state
is not a process kill, network firewall, or multi-host consensus.

[Detailed Phase 7 operating instructions](../../docs/PHASE7_RESILIENCE.md)


## Phase 8 — Release and infrastructure validation

This branch adds cross-process persistence challenges, a SHA-256
release inventory and verifier, a safe isolated restore rehearsal and
an independent-worker coordinator restart drill.

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/prepare-hostinger.mjs
node host/cli.mjs ops release verify "$PWD/dist/hostinger"
~~~

You can test a specific persistent state path across TWO separate
CLI processes:

~~~bash
node host/cli.mjs init
node host/cli.mjs ops persistence prepare
node host/cli.mjs ops persistence verify
node host/cli.mjs ops preflight
~~~

A real hosting test also requires a genuine manual server/app restart
**between** `prepare` and `verify`. Running consecutive local
commands alone is **not** Hostinger evidence. The verifier does not
control hPanel or install cloud services.

After making a verified snapshot, rehearse a restore without touching
production:

~~~bash
node host/cli.mjs backup ./backup-for-drill
node host/cli.mjs ops restore-drill ./backup-for-drill
~~~

The Phase 8 hosted preflight requires the packaged release root to
match the executing code directory, valid release file hashes, a
verified cross-process storage challenge and manual verification of
TLS, persistence, cron and single-writer storage.

[Full Phase 8 validation runbook](../../docs/PHASE8_DEPLOYMENT.md)


## Phase 9 — Read-only HTTPS coordinator canary

Test the real coordinator's admin/worker boundaries without submitting
work or modifying remote state. The URL must be explicit HTTPS (public
port 443), and the expected host/organism identity must be independently
known. The CLI never permits ordinary remote HTTP.

Local simulated checks:

~~~bash
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
~~~

To run against your own future coordinator, configure the six
`ELDRITCH_CANARY_*` variables documented in the operator guide,
including a separate scoped worker token, then run:

~~~bash
node host/cli.mjs canary run
node host/cli.mjs canary history
~~~

The second command requires an optional private
`ELDRITCH_CANARY_EVIDENCE_DIR`. Results contain no bearer tokens or
raw server responses, and the canary does not claim tasks, mutate
memory, download models, or deploy code.

A successful result is **read-only connectivity evidence**, not
proof that the physical Windows worker or Hostinger cron/persistence
has been validated. Real-world validation remains a release blocker.

[Phase 9 operation and security details](../../docs/PHASE9_CANARY.md)
