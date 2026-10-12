# ELDRITCH

## For VS Code + Codex contributors

**Active Codex branch:** `codex/phase10-integration`, based on all
nine prior feature phases. The repository remains private; `main` is
still separate and must not be overwritten.

**Read first:** [Codex repository instructions](AGENTS.md) and the
[complete architecture, history and engineering handoff](docs/CODEX_HANDOFF.md).
The handoff details the project vision, individual phase implementations,
languages, real deployment blockers, safety invariants and a concrete
next engineering backlog.

~~~bash
git clone --branch codex/phase10-integration \
  https://github.com/mahmudshayan2248/eldritch.git ELDRITCH
cd ELDRITCH
open -a "Visual Studio Code" .
~~~

After opening the whole repository in VS Code, select the official
Codex extension and ask it to read `AGENTS.md` and
`docs/CODEX_HANDOFF.md`, run safe offline checks, and implement the
first highest-impact verified integration improvement.

**No live Hostinger deployment or physical Windows Mac mini test has
been performed.** Codex should not invent deployment evidence, alter
private persistent data, or merge into `main` without approval.

---


## Phase 9 — Remote Canary and Deployment Evidence (not deployed)

New branch `feature/phase9-canary` extends Phases 1–8 with a
**read-only, explicit HTTPS canary** to test your eventual ELDRITCH
coordinator. It verifies process liveness, actual readiness, durable
identity, protected admin access, scoped worker authentication and
worker/admin privilege separation.

A new read-only worker route, `POST /api/v1/mesh/auth-check`, verifies
an existing scoped worker token **without claiming any jobs**.
The canary sends no action-changing requests and can optionally append
sanitized measurements to a private hash-chained evidence ledger.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
~~~

These local tests do not contact Hostinger or the Windows Mac mini.
The real HTTPS test requires your own domain, independently observed
ELDRITCH identity, and administrator/worker credentials configured
in your own terminal. **No endpoint or credentials have been entered
or tested remotely yet.**

[Phase 9 runbook and real-world verification checklist](docs/PHASE9_CANARY.md)

---


## Phase 8 — Deployment Readiness (not deployed)

**`feature/phase8-deployment`** inherits all earlier phases and adds
release integrity checks, cross-process persistence evidence, a
separate-coordinator/worker HTTP restart drill, safe isolated
restore rehearsal and stricter Hostinger deployment preflight.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/prepare-hostinger.mjs
node host/cli.mjs ops release verify "$PWD/dist/hostinger"
node host/cli.mjs ops doctor
~~~

For a genuine hosting test, on the **actual target server** run
`ops persistence prepare`, manually restart or redeploy in the hosting
control panel, then run `ops persistence verify` using the same
private persistent data directory. Process-ID difference is only local
evidence; it does not prove a real provider restart by itself.

**No Hostinger deployment or physical Mac mini test has occurred.**
The release remains gated and has not been merged to stable `main`.

[Phase 8: rollout, validation and rollback instructions](docs/PHASE8_DEPLOYMENT.md)

---


## Phase 7 — Operational Resilience (prototype)

**New branch `feature/phase7-resilience`** includes everything from
Phases 1–6 and adds an operator emergency stop, durable interlock audit,
remote lease fencing, readiness diagnostics, bounded activity metrics,
verified backups, and a fail-closed hosted startup preflight.

The physical Mac mini has **not** been connected, and Hostinger has
**not** been deployed or independently verified.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs init
node host/cli.mjs ops doctor
node host/cli.mjs ops metrics
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs cycle
node host/cli.mjs ops resume RESUME_ELDRITCH
~~~

The active safety interlock blocks scheduled work, source requests,
worker leases, rule execution and model inference. Restarts cannot
silently clear a paused or emergency state. Rescue and inspection
remain available; resumption is explicit.

[Complete Phase 7 operator and Hostinger preflight guide](docs/PHASE7_RESILIENCE.md)

---


## Phase 6 — Code-First Intelligence (optional)

**Implemented on `feature/phase6-intelligence` as an opt-in prototype,
not deployed.** ELDRITCH now measures a deterministic classifier's
capability gaps, routes only uncertain classifications through a typed
Gleam policy, and supports an optional, loopback-only local Ollama model.

The AI adapter is **disabled by default**. Models cannot execute code,
control permissions, modify repositories, or approve production changes.
Every model must demonstrate a measurable improvement over rules on a
separate holdout before an operator can explicitly enable it.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs ai status
node host/cli.mjs ai gap
node host/cli.mjs ai classify "Laboratory enzymes and molecules"
~~~

These commands use **no model or GPU** unless the operator separately
configures, benchmarks and enables a local model. Existing perception,
behavior, evolution and worker-mesh operations remain code-only.

[Phase 6 architecture, model opt-in and benchmark guide](docs/PHASE6_INTELLIGENCE.md)

---


## Phase 5 — Distributed Nervous System (candidate)

**New branch:** `feature/phase5-distribution` inherits all Phases 1–4.
ELDRITCH now supports a single-coordinator durable queue, individually
authenticated workers, fenced 60-second leases, bounded retries and
offline recovery. A Windows/macOS/Linux Node worker can connect outward
through authenticated HTTPS once a secure coordinator is deployed.

The present worker tasks are deliberately limited to pure, bounded
text/numeric analysis. No arbitrary code execution, public deployment or
real Mac mini connection has occurred.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs mesh provision mac-mini-01
node host/cli.mjs mesh enqueue-text demo:1 "Learning from an approved observation"
node host/cli.mjs mesh status
node host/cli.mjs mesh jobs
node host/cli.mjs backup ./eldritch-checkpoint
node host/cli.mjs backup verify ./eldritch-checkpoint
~~~

For a short-lived trusted local fallback, provision `host-local` and
run `node host/cli.mjs mesh local-once host-local`. Work is safe to
retry after an offline worker lease expires. Production multi-host
coordinator writes require transactional shared storage; file locks
are only single-host safe.

[Phase 5 operations, worker setup and deployment constraints](docs/PHASE5_DISTRIBUTION.md)

---


## Phase 4 — Controlled Evolution Laboratory

**Implemented on `feature/phase4-evolution`; no Hostinger deployment.** The
typed Gleam mutation core generates bounded numeric candidate configurations.
An offline synthetic evaluator compares training and held-out data, rejects
regressions, and persists replayable, verifiable experiments.

Promotion is never automatic: `stage` → `shadow` → explicit `approve` →
explicit `promote` is required. Rollback restores the previous approved
genome while incrementing its revision. Approved observation intervals and
task cost budgets are applied during real Phase 2/3 cycles.

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs lab run 13 16
node host/cli.mjs lab list
node host/cli.mjs lab stage EXPERIMENT_ID
node host/cli.mjs lab shadow EXPERIMENT_ID
node host/cli.mjs lab approve EXPERIMENT_ID I_APPROVE_PROMOTION
node host/cli.mjs lab promote EXPERIMENT_ID PROMOTE_NOW
node host/cli.mjs lab status
~~~

The simulation is not a claim of real-world optimization, isolated
operating-system execution or permission to modify ELDRITCH's source code.
No external cloud changes are made during experiments.

[Complete Phase 4 evolution, staging and rollback guide](docs/PHASE4_EVOLUTION.md)

---


## Phase 2 — Perception and synchronized memory

**Implemented on this branch; deployment pending.** ELDRITCH can now monitor
explicitly approved public JSON feeds / GitHub releases, recognize and persist
new observations, record Gleam-classified discoveries, search its growing
source-attributed memory, and import/export HMAC-signed memory bundles
between authorized offline nodes.

It also provides a **bounded single-cycle mode** compatible with scheduled
jobs on shared hosting, plus a tested compiled-JavaScript deployment package.

~~~bash
cd cores/gleam
gleam build --target javascript
node host/cli.mjs sources add "Gleam releases" https://api.github.com/repos/gleam-lang/gleam/releases github-releases 15
node host/cli.mjs sources list
node host/cli.mjs sources enable YOUR_SOURCE_ID
node host/cli.mjs cycle
node host/cli.mjs memory stats
node host/cli.mjs memory list
node scripts/prepare-hostinger.mjs
~~~

**No cloud deployment or live distributed database is claimed.** Memory
exchange is currently explicit, offline, authenticated and idempotent.
Canonical state on Hostinger needs a verified persistent storage location
before production activation.

[Phase 2 operating and Hostinger guide](docs/PHASE2_PERCEPTION_HOSTINGER.md)
· [Native Gleam core](cores/gleam/README.md)

---


## Experimental native core — Gleam + Erlang/OTP

**Working branch:** `feature/gleam-beam-core` · **Original Python Genesis:** preserved on `main`.

ELDRITCH now has a **typed Gleam organism core** that compiles for both JavaScript and
Erlang/BEAM. The same state machine powers a persistent Node.js host and a supervised
Erlang worker. **No LLM, GPU, or paid API is required for this prototype.**

- [Native Gleam source and run commands](cores/gleam/README.md)
- [Architecture Decision Record — Gleam dual-runtime](docs/ADR-0001-GLEAM-CORE.md)
- [Dual-target CI](.github/workflows/native-gleam.yml)

**Start locally:**

~~~bash
cd cores/gleam
gleam test --target javascript
gleam test --target erlang
gleam build --target javascript
node host/cli.mjs init
node host/cli.mjs tick
node host/cli.mjs status
~~~

Hostinger deployment is **not yet enabled or verified**; the Node host is
localhost-only and uses bounded single-node JSONL persistence.

---

> A code-first, persistent, adaptive digital entity.

**Project status:** Phase 1 — Genesis (functional local prototype)

This README displays the complete master plan directly on the GitHub repository homepage. The canonical specification is also maintained in [Eldritch_MASTER_PLAN.md](Eldritch_MASTER_PLAN.md).


## Genesis runtime — build status

**Implemented:** Python 3.11+ command-line runtime, stable identity, persistent
SQLite event journal, durable leased job queue, recurring scheduler, allowlisted
rules, opt-in RSS/Atom/JSON observation, observation deduplication, evidence-linked
knowledge graph, bounded numerical evolution experiments, backup tool, and
authenticated private control API. Unit tests run in GitHub Actions.

**AI dependency:** None. **Hosting:** Local development works; Hostinger
deployment is intentionally deferred until shared-hosting limits are checked.

### Start on your Mac

~~~bash
git clone https://github.com/mahmudshayan2248/eldritch.git
cd eldritch
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
eldritch init
eldritch tick
eldritch status
~~~

Run a persistent local process with \`eldritch run\`, or start the private
control API with \`eldritch serve\`, then visit
\`http://127.0.0.1:8765/api/v1/status\`.

### Engineering documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Local operations and command examples](docs/OPERATIONS.md)
- [Security boundaries](docs/SECURITY.md)
- [Full master plan](Eldritch_MASTER_PLAN.md)

The complete founding master plan continues below, rendered directly on this
repository's homepage.


---

# ELDRITCH — Master Plan

**Status:** Foundational specification (v0.1)  
**Established:** 2026-10-12  
**Repository:** `mahmudshayan2248/eldritch` (private)  
**Project identity:** ELDRITCH — a code-first, persistent, adaptive digital entity.

## 1. Vision

Build a private, unobtrusive digital organism that persists across machines and hosting environments, observes authorized public internet information, develops structured memory, detects patterns, performs bounded experiments, and adapts its own configurations and modular behavior through verifiable algorithms. ELDRITCH is not a chatbot, streaming website, or conventional AI assistant. It is a long-lived software system with an evolving internal state.

**Non-goals:** Claims of consciousness, covert compromise of third-party systems, manipulation or impersonation, unauthorized data collection, uncontrolled self-replication, and maximizing code-line counts for their own sake. Private operation does not mean undetectability to network operators.

## 2. Foundational principles

1. **Code first:** Prefer deterministic programs, rules, statistics, graph algorithms, simulations, and evolutionary optimization. Integrate local AI models only where conventional methods are demonstrably inadequate.
2. **Persistent identity:** Store durable identity, memory, configuration, and an append-only event history independently of any one machine.
3. **Autonomy within boundaries:** Permit scheduled observation, analysis, and sandbox experiments; require human approval for production code promotion, expansion of permissions, and external consequential actions.
4. **Graceful degradation:** ELDRITCH must resume after restarts and continue useful hosted functions when the Mac mini is offline.
5. **Modular evolution:** Components have explicit contracts and versions; test candidate changes before promotion; support rollback.
6. **Security and provenance:** Least privilege, source attribution, rate limits, privacy protection, immutable audit logs, backups, and emergency stop.
7. **Real capability over size:** Do not pursue billions of source lines as a metric of intelligence or quality.

## 3. Deployment strategy

**Stage A — Localhost:** Develop and test the initial runtime locally; use reproducible development configuration and automated tests.

**Stage B — GitHub:** Keep ELDRITCH in a separate private repository with `main`, versioned releases, code review, CI, and a protected secrets policy. Never commit credentials or private datasets.

**Stage C — Hostinger:** Deploy only workloads compatible with the user's existing Hostinger Business shared-hosting limits. Validate supported Node.js execution, cron frequency, process lifetime, filesystem persistence, database availability, and resource limits before deployment. Do not assume uninterrupted daemon execution. Implement checkpointed, short-lived scheduled jobs and a hosted API where supported. Upgrade to a VPS only when required by measured constraints.

**Stage D — Optional Mac mini:** Run CPU-intensive workers opportunistically when online. Its loss must not destroy state or stop hosted functions. Workers use authenticated task leases and idempotent completion.

**Future:** Additional user-controlled worker nodes, storage, and local AI inference adapters. Hosting availability is distinct from continuous computation.

## 4. Capability map (without LLMs)

### 4.1 Perception
- Approved-source registry; RSS, public APIs, licensed datasets, public Git repository watchers.
- Polite crawlers honoring access restrictions, rate limits, and applicable terms.
- Content normalization, hashing, deduplication, change detection, source metadata and provenance.

### 4.2 Memory and knowledge
- Append-only event journal, versioned facts, temporal relationships, provenance and confidence annotations.
- Structured database, graph representations, archival search, checkpoints, snapshots and restoration.
- Retention, deletion, and data-minimization policies.

### 4.3 Autonomous decision engine
- State machines, rule engine, task dependency graphs, priority and utility scoring.
- Scheduling, retries, timeouts, idempotency keys, quotas, backpressure, and task cancellation.
- Policy enforcement before any externally visible action.

### 4.4 Evolution and adaptation
- Genetic algorithms and evolutionary search over sandboxed configuration and bounded modules.
- Fitness functions, baseline comparisons, reproducible experiment seeds, statistical evaluation.
- Staged rollout, human-reviewed promotion, and rollback; no unrestricted self-modification in production.

### 4.5 Digital metabolism
- CPU, RAM, disk, storage, bandwidth, and task-budget accounting.
- Adaptive scheduling, resource throttling, idle-time experiments, capacity planning.

### 4.6 Distributed nervous system
- Event messaging, durable queues, service discovery, heartbeats, leases, worker registration.
- Failure detection, at-least-once delivery with idempotent handlers, reconnect and recovery.
- Add distributed coordination only when a single-node system is demonstrably insufficient.

### 4.7 Self-healing and observability
- Health checks, structured logs, metrics, tracing, circuit breakers, restart policies.
- Backup integrity checks, restore drills, incident history, alerting and safe-mode controls.

### 4.8 Experimental laboratory
- Isolated simulations, Monte Carlo experiments, cellular automata, rule-based agent populations.
- Hypothesis registry, measurement, experiment reproducibility, artifact retention.

### 4.9 Knowledge discovery
- Graph traversal, clustering, anomaly detection, time-series methods, association rules.
- Distinguish statistical correlation from validated causal findings.

### 4.10 Private control plane
- Authenticated dashboard with system topology, event timeline, memory browser, worker health.
- Experiment approvals, permissions, audit review, resource budgets, pause and emergency stop.

## 5. Technology direction (subject to benchmarking)

- **Initial runtime:** Python and/or Node.js; keep the Genesis prototype small and compatible with local development and Hostinger constraints.
- **Performance-sensitive modules:** Rust only if profiling demonstrates a need.
- **Initial persistence:** SQLite for local prototyping; MySQL or PostgreSQL where the hosting environment supports it. Plan a migration path and backups.
- **Queue:** Database-backed jobs initially; consider NATS JetStream when multi-node scale justifies it.
- **Cache:** In-process or database-backed initially; Redis/Valkey only if supported and justified.
- **Monitoring:** Structured logs and health endpoints first; Prometheus/Grafana later where deployment permits.
- **Deployment:** GitHub CI, scripted deployment, and Docker Compose only on infrastructure that supports containers.
- **Connectivity:** TLS, scoped tokens, optional WireGuard/Cloudflare Tunnel for user-controlled nodes.
- **AI:** Disabled by default. Future inference adapter supports local models without coupling core services to them.

## 6. Development roadmap and acceptance criteria

### Phase 1 — Genesis: birth
**Deliver:** Repository skeleton, configuration validation, identity record, local runtime, append-only event journal, scheduler, health endpoint, CLI, unit tests, shutdown/restart recovery, and basic security controls.

**Done when:** A fresh clone starts locally, executes scheduled idempotent tasks, persists events across restarts, reports health, and passes CI without secrets.

### Phase 2 — Senses
**Deliver:** Source registry, a handful of explicitly approved public sources, fetch scheduling, normalization, deduplication, source provenance, and change events.

**Done when:** Repeated fetches do not duplicate unchanged observations, source restrictions are respected, and failed fetches recover safely.

### Phase 3 — Behavior
**Deliver:** Declarative rules, goal/task queue, priorities, dependencies, quotas, bounded autonomous workflows.

**Done when:** Every action can be traced to a rule and event; budgets and approval gates are enforced.

### Phase 4 — Evolution
**Deliver:** Sandbox experiment harness, mutation of permitted configurations, fitness scoring, experiment registry, reproducible comparisons, and controlled promotion.

**Done when:** A candidate is only promoted after objective tests and owner approval; rollback is tested.

### Phase 5 — Expansion
**Deliver:** Hosted checkpointed execution, optional Mac mini worker, authenticated job leasing, offline recovery, monitoring and restore drills.

**Done when:** Mac mini outages do not corrupt or strand hosted state, and jobs safely resume when workers reconnect.

### Phase 6 — Intelligence (optional, later)
**Deliver:** Capability-gap assessment, local model adapter, cost/latency/resource budgets, human review and fallback to code-only mode.

**Done when:** A model measurably improves a specific task and its failure cannot break core persistence, security, or scheduling.

## 7. Initial repository structure (proposal)

```text
eldritch/
├── Eldritch_MASTER_PLAN.md
├── README.md
├── .gitignore
├── .env.example
├── pyproject.toml
├── src/eldritch/
│   ├── core/
│   ├── memory/
│   ├── scheduler/
│   ├── perception/
│   ├── experiments/
│   ├── policies/
│   └── api/
├── tests/
├── docs/
├── scripts/
└── .github/workflows/
```

This is a roadmap, not a claim that these modules have already been implemented.

## 8. First implementation backlog

1. Create private GitHub repository `mahmudshayan2248/eldritch` and commit this plan.
2. Add README, contribution conventions, license decision, `.gitignore`, `.env.example`.
3. Implement Genesis identity, config, structured logging and SQLite event journal.
4. Implement scheduler with idempotency, leases, restart recovery and bounded retries.
5. Add health endpoint, local CLI, tests, and GitHub Actions CI.
6. Add first approved-source observer and change-detection pipeline.
7. Validate Hostinger shared-hosting constraints and prototype scheduled hosted execution.
8. Add optional Mac mini worker after hosted persistence and recovery are proven.

## 9. Outstanding decisions

- Confirm supported Hostinger execution model and database engine.
- Choose the Genesis primary language based on deployment constraints.
- Define the first approved public information sources and observation intervals.
- Set storage, bandwidth, and CPU budgets; retention and backup schedules.
- Decide the repository license (keep private initially).

## 10. Working agreement

Use this document as the canonical high-level specification for future ChatGPT/Codex work. Update it through version-controlled commits when goals or architecture change. Each implementation milestone should include tests, operational instructions, security review, and a short status entry. Never claim a feature is implemented until its code and tests are present.
