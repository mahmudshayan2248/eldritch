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


## 11. Implementation status — 2026-10-12 (feature branches)

This roadmap remains the canonical specification. Implemented capabilities
below are **prototype code and CI results**, not production deployment:

| Phase | Feature-branch implementation | Remaining acceptance blockers |
|---|---|---|
| 1 — Genesis | Gleam organism, Node host, persistent identity/events, heartbeat, lock, tests | Host runtime resilience under real outages |
| 2 — Senses | Explicitly approved HTTPS JSON sources, source-attributed memory and offline signed bundles | Live-host persistent storage and larger data collection |
| 3 — Behavior | Declarative rules, priorities, dependencies, bounded local actions, approvals | External workflows require transactional side-effect controls |
| 4 — Evolution | Gleam numeric mutations, synthetic evaluation, held-out gates, shadow estimates, manual staged promotion and rollback | Real-world validation; anomaly-threshold live integration |
| 5 — Expansion | Scoped worker credentials, durable single-coordinator queue, leased/fenced jobs, retries, offline fallback, snapshot integrity tests | Connect the physical Mac mini, verify Hostinger deployment and persistence; move to a transactional backend for any multi-coordinator cluster |
| 6 — Intelligence | Code-first classifier and typed Gleam escalation policy; optional loopback-only Ollama adapter, measured benchmark gate, model quotas, circuit breaker, audit and code fallback | Install/test a real locally chosen model; independently verify improvement on representative held-out samples |

Development branches inherit previous feature work. The latest Phase 5
prototype is in `feature/phase5-distribution`, forked from
`feature/phase4-evolution`. The stable `main` branch has not yet
been updated with the new native-core implementation. A separate test,
review, and merge will be needed before production promotion.

**Operational security:** Existing JSON and file locks are authoritative
only for one coordinator host and its local filesystem. Signed offline
memory bundles do not provide consensus. HTTPS worker credentials are
scoped, but must be stored securely, rotated if compromised, and never
committed. Backups are private and verified before test restoration.

Detailed operations and test notes:
[Phase 2](docs/PHASE2_PERCEPTION_HOSTINGER.md) ·
[Phase 3](docs/PHASE3_BEHAVIOR.md) ·
[Phase 4](docs/PHASE4_EVOLUTION.md) ·
[Phase 5](docs/PHASE5_DISTRIBUTION.md).


## 12. Phase 6 implementation update — 2026-10-12

The `feature/phase6-intelligence` branch extends the verified Phases 1–5.
The existing model-independent system remains authoritative; no model is
required or enabled. Pure Gleam `intelligence.gleam` implements a typed
escalation decision and is tested on JavaScript and Erlang/OTP targets.
A Node adapter provides a deterministic code classifier and an explicitly
configured **localhost-only** Ollama JSON-label classifier.

The evidence gate measures fixed training and holdout accuracy, requires
non-regression and held-out improvement, enforces a daily inference limit,
rejects untrusted output, tracks bounded usage, and falls back to code
after outages and invalid responses. Human approval is required to enable.
No private memory is automatically transmitted to any AI service.

**Verified in CI with mocked model responses only.** Real hardware, model
installation, empirical performance, Hostinger persistence, cross-device
worker onboarding, and production networking remain unverified.

This completes **Phase 6 adapter implementation**, but it does not
satisfy the end-to-end real-world acceptance gate. Follow the operator
instructions in [Phase 6](docs/PHASE6_INTELLIGENCE.md). Future phases
should prioritize live deployment hardening and measured capability
improvements rather than uncontrolled model expansion.


## 13. Phase 7 Operational Resilience — 2026-10-12

The experimental `feature/phase7-resilience` branch inherits Phases 1–6
and adds a persistent operator interlock, an emergency state, explicit
pause/resume confirmations, automatic fencing of outstanding worker
leases, a non-writing diagnostic doctor, bounded operational counters,
and a hosted Node startup preflight. These features are verified in
automated local and HTTP integration tests, not actual production.

**Safety invariants:**

- Identity persistence also requires the safety-state document. Missing
  or corrupt interlock data causes startup/mutating operations to fail
  rather than clearing a previously saved stop.
- A stop persists before active worker leases are revoked. A resume
  invalidates any remaining old leases before opening new work.
- No new heartbeat, source sampling, observation commit, task execution,
  staged experiment promotion, worker claim/finish or model inference
  is accepted while work is blocked.
- Manual inspection, backups, source deactivation, job cancellation,
  worker disabling, and controlled recovery remain possible.
- Externally bound coordinator startup requires explicit operator
  attestations of persistent private storage, TLS, single-writer
  access, cron limits and a strong secret. These attestations are
  not evidence of actual Hostinger verification.
- A local `doctor` report is separate from a successful physical
  outage test, storage persistence demonstration, or network audit.

**Remaining release blockers:** do not merge to `main` or deploy to
Hostinger until a fresh-clone local startup, a physical Mac mini worker
test, controlled coordinator power-loss/recovery, Hostinger filesystem
persistence/cron validation, protected secrets configuration, and a
manual restore drill have been completed and documented. Database-backed
coordination is still required for more than one coordinator process
authority. No real-world capability gain from optional local AI is
established.

[Read the operator runbook](docs/PHASE7_RESILIENCE.md).


## 14. Phase 8 Deployment Readiness — 2026-10-12

The latest experimental branch `feature/phase8-deployment` inherits
the Phases 1–7 prototype. It adds verifiable SHA-256 release manifests,
separate-process private-storage challenge/verification, isolated
snapshot restore rehearsals, a real loopback HTTP simulation of
coordinator restart and distinct worker completion, and an upgraded
fail-closed hosted preflight.

The preflight requires:
- an absolute private data directory;
- a verified storage-challenge receipt across different process IDs;
- the executing code directory to match a verified release inventory;
- healthy internal state and adequate disk;
- an operator-configured strong admin token and correct managed-web mode;
- separately attested persistent hosting storage, TLS termination,
  cron restrictions and single-writer data access.

These checks are necessary release-candidate conditions, NOT conclusive
proof of live Hostinger suitability. A challenge verified by separate
CLI processes is not equivalent to observing a real provider restart
or redeployment.

**CI acceptance:** both Gleam targets, all Node test files, packaged
app smoke, backup restoration, and the independent-process restart
drill must pass before treating the branch as a validated candidate.

**Release blockers (physical execution still required):**
- fresh clone and tests on the real MacBook;
- real Hostinger storage persistence after both app restart and a
  redeployment, with independent human observation;
- HTTPS and per-worker-token access checks over the actual external
  route;
- real Mac mini onboarding, disconnect, reconnect and stale-lease
  tests through its Windows host;
- off-host backup and verified restore rehearsal;
- no overlapping coordinator instances or use of shared JSON files
  across disjoint machines;
- measurement of real response latency and resource usage under the
  actual hosting account limits.

Do not deploy or merge the experimental branch to `main` until these
gates have documented results. The rollout and state restoration
remain operator-controlled and deliberately nonautomatic.

See [Phase 8 deployment validation](docs/PHASE8_DEPLOYMENT.md).


## 15. Phase 9 — Remote Canary and Evidence (2026-10-12)

A new `feature/phase9-canary` branch builds on the tested Phase 8
deployment-readiness tools. It adds one purposely READ-ONLY control-plane
probe for a real HTTPS coordinator owned by the operator.

Implemented scope:
- fixed maximum eight safe HTTP requests with short timeouts,
  small response budgets and no redirects;
- independently pinned expected HTTPS hostname and organism identity;
- anonymous-admin denial and valid-admin read-only status tests;
- safety-aware readiness and single-coordinator diagnostics;
- scoped worker credential validation via the new read-only
  `/api/v1/mesh/auth-check` route without taking or completing jobs;
- explicit verification that worker credentials cannot access admin
  routes; and
- optional bounded local evidence history, with private storage,
  schema-restricted measurements, and a tamper-detecting hash chain.

The canary only runs when explicitly invoked with private environment
credentials. It never changes the target, starts a runtime, installs a
model, runs jobs, deploys a release, or upgrades `main`.

**Scope of evidence:** passing isolated GitHub Actions tests proves the
probe and its permission boundaries worked against an isolated Node
runtime. Real HTTPS evidence requires running the canary from the
operator's computer against an actually deployed coordinator. Even a
successful remote canary is not evidence of long-term Hostinger uptime,
filesystem durability across provider redeployment, correct cron
behavior, or physical Windows Mac mini recovery.

**Release blockers remain unchanged:** actual hosting validation,
a real remote worker test, controlled outage drill, off-host backups,
and operator-reviewed release/rollback. For more than one coordinating
process authority, transactional cross-host storage and durable
fencing are still needed.

See [Phase 9 canary operator guide](docs/PHASE9_CANARY.md).
