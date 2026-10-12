# ELDRITCH — Codex Project Handoff and Engineering Context

**Handoff date:** 2026-10-12  
**Repository:** `mahmudshayan2248/eldritch` (**private**)  
**Codex working branch:** `codex/phase10-integration`  
**Inherited code:** full `feature/phase9-canary` branch history and the cumulative Phases 1–9 prototype  
**Development target:** local macOS VS Code + Codex, with later review for Hostinger Business shared hosting and an intermittent Windows 10 Mac mini worker  
**Important distinction:** “implemented and CI-tested” is **not** “deployed and exercised on real hardware.”

## A. Mission and expected outcome

Build **ELDRITCH**, a long-lived, evolving but bounded software-based digital entity. It is not meant to be another chatbot, a streaming site, a conventional AI assistant, a claim of consciousness, or a stealth malware platform.

Long-term goals:

1. Maintain a **stable persistent identity** and reproducible journal across process restarts and eventual host migrations.
2. Keep its “organs” modular: typed core, sensory inputs, durable memory, scheduling, behaviors, experiments, adaptation, distributed workers, telemetry, and operator controls.
3. Observe **explicitly approved public sources** within rate limits; retain provenance, avoid duplicate observations, and reason using deterministic rules, statistics and formal algorithms first.
4. Convert observations into useful, bounded analysis and local tasks through transparent policies, cost budgets, queues, and human approval where consequences require it.
5. Measure capability improvements on held-out data, test proposed changes, and support audit, rollback, and safe emergency stop.
6. Eventually run a reliable private **single-coordinator hosted nucleus** even while optional home computers are offline.
7. Expand to multiple owner-controlled workers, storage and computation only when the task/storage protocol is safe under disconnection and replay.
8. Add local AI only for measurable gaps where ordinary programmatic methods demonstrably fail. Local inference is optional and restricted; do not make the organism depend on it.
9. Favor real, tested capabilities over extravagant file counts, arbitrary technology proliferation, or more nominal development phases.

Read `Eldritch_MASTER_PLAN.md` for the full canonical objectives, non-goals, and original architectural roadmap. Its early sections contain some aspirational modules (e.g., SQLite, richer sensor protocols). **Do not mistake planned features for implemented files**.

## B. Ground truth: current development status

Cumulative branches (each later branch inherits earlier work):

| Branch | Milestone |
| --- | --- |
| `main` | Earlier Genesis/original repository; **not** the complete current native project |
| `feature/gleam-beam-core` | Gleam Genesis and Phases 1–3 |
| `feature/phase4-evolution` | Bounded experiment/evolution controls |
| `feature/phase5-distribution` | Scoped remote workers, durable coordinator ledger |
| `feature/phase6-intelligence` | Optional code-first classification and local Ollama adapter |
| `feature/phase7-resilience` | Application emergency-stop interlock and doctor |
| `feature/phase8-deployment` | Release checksums, process continuity and restore/topology drills |
| `feature/phase9-canary` | Read-only external HTTPS canary, authorization probes and private evidence ledger |
| `codex/phase10-integration` | **Your working branch**; starts with cumulative source plus this handoff |

As of handoff, Phase 9 GitHub CI had passed dual Gleam targets and Node tests. That is **historical branch CI evidence**, not proof the current workstation has compiled or successfully exercised every test. Verify again locally and in this branch.

What is **not confirmed**: any live Hostinger ELDRITCH service; any real externally reachable coordinator; real Hostinger persistent storage behavior; a working Windows Mac mini ELDRITCH worker connection; actual power-loss survival on the physical hosts; active-active distributed consensus; real AI model benchmark on user's hardware; production readiness.

## C. Programming languages and architectural division

- **Gleam 1.18.x:** typed organism state/transition logic, permission/policy decisions, deterministic mutation and simulation logic; compiles to **JavaScript** for Node and to **Erlang** for BEAM.
- **JavaScript ES modules / Node.js 20+:** main operational host: filesystem, durable journal, HTTP APIs, HTTPS perception, worker authentication and leases, task coordination, tests, packaging, local-model adapter, canary, CLI.
- **Erlang/OTP:** a supervision/worker **demonstration and CI-tested smoke test**, *not* an always-running production BEAM network and not a substitute for the Node coordinator.
- **Python:** an earlier separate Genesis prototype in the repository; not the active native runtime or a dependency for routine Node/Gleam work.
- **Rust/Haskell/Prolog/Elixir:** optional future experiments, **not current integrated requirements**. Do not insert them merely to increase complexity.

The active source root is `cores/gleam`. Unlike many Node repositories, **the compiled Gleam JS must exist before importing the Node operational runtime**. Usually run `gleam build --target javascript` before `node --test host/*.test.mjs`.

## D. Main code map

These paths are the conceptual map; inspect the actual implementations, exports and test contracts before editing:

| Path | Responsibility |
| --- | --- |
| `cores/gleam/src/eldritch_native/` | Typed Gleam organism, policies, experimental math, observational signals and inference escalation gate |
| `cores/gleam/test/` | Gleam cross-target deterministic regression tests |
| `cores/gleam/beam/` | Erlang/OTP supervision and smoke demonstration |
| `cores/gleam/host/store.mjs` | Private data root, identity and event journal, atomic JSON writes, local exclusive locking |
| `cores/gleam/host/runtime.mjs` | Genesis, heartbeat, events/status, backup orchestration |
| `cores/gleam/host/perception.mjs`, `memory.mjs`, `cycle.mjs` | Approved HTTPS feeds, immutable sourced observations, scheduling and ingestion |
| `cores/gleam/host/replication.mjs` | Authenticated **offline** memory-bundle export/import; not shared live state or consensus |
| `cores/gleam/host/behavior*.mjs` | Rule installation, priority/dependency planning, human gates, bounded task execution |
| `cores/gleam/host/evolution-control.mjs` | Seeded experiments; training/holdout tests, shadow forecast, manual approval/promotion/rollback |
| `cores/gleam/host/mesh-state.mjs` | Private single-writer ledger; worker credentials, leases, fencing, retries, dead jobs, results |
| `cores/gleam/host/mesh-work.mjs` | Two allowlisted pure workloads: bounded text statistics and numeric profile |
| `cores/gleam/host/worker.mjs`, `mesh-local.mjs` | Portable scoped worker and trusted coordinator-local bounded fallback |
| `cores/gleam/host/intelligence-*.mjs` | Deterministic classifier, optional loopback Ollama, benchmark gate/quota/fallback |
| `cores/gleam/host/resilience-*.mjs`, `operational-metrics.mjs` | Persistent pause/emergency interlock, audited transitions, health checks, aggregate counters |
| `cores/gleam/host/backup-integrity.mjs`, `restore-drill.mjs` | Checksummed snapshots and isolated copy/read validation |
| `cores/gleam/host/deployment-persistence.mjs` | Separate-process identity/journal challenge (NOT proof of real hosting restart) |
| `cores/gleam/host/release-manifest.mjs` | SHA-256 packaged release inventory, NOT a digitally signed artifact |
| `cores/gleam/host/production-canary.mjs`, `canary-evidence.mjs` | Read-only HTTPS/identity/auth probe; sanitized local evidence |
| `cores/gleam/host/cli.mjs` | Operator CLI, HTTP admin API, worker-only endpoints; start here for command and route behavior |
| `cores/gleam/scripts/prepare-hostinger.mjs` | Node/Gleam JS package and fail-closed deployment environment example |
| `cores/gleam/scripts/validate-topology.mjs` | Isolated independent coordinator-process restart and worker HTTP drill |
| `.github/workflows/native-gleam.yml` | Node regression, package smoke, Gleam JavaScript + Erlang checks |
| `docs/PHASE2_*.md` to `docs/PHASE9_*.md` | Focused operational runbooks, constraints and phase-specific limits |

**Important:** `main`, local workstation files, GitHub-hosted branch files, and a production server are different copies. GitHub branch updates do not automatically update local files or deploy a service.

## E. Implemented milestones and genuine limits

**Phase 1 — Genesis:** identity, pure typed state evolution, heartbeat/energy, persistent private journal and replay, CLI/API, test coverage. Identity changes must never be accidental.

**Phase 2 — Perception and memory:** explicitly registered/approved HTTPS JSON Feed and GitHub Releases URLs; DNS/TLS and response-size constraints; provenance; immutable content-addressed observation records; offline signed bundles. No arbitrary web crawling, RSS/XML ingestion or universal internet access.

**Phase 3 — Behavior:** declarative local rules, dependencies, deterministic planning and bounded cost budgets, approval for selected actions. Not an unrestricted action agent and no unapproved shell tools.

**Phase 4 — Evolution:** seeded bounded numeric candidate configurations, synthetic train/holdout evaluator, read-only workload forecasts, staged manual approval/promotion/rollback. The anomaly threshold is not necessarily wired to a real-world classifier. No automatic self-rewriting code or deployment.

**Phase 5 — Worker mesh:** 16 worker capacity, durable queue up to 256 jobs, scoped independent 256-bit worker credentials, 60-second leases/fencing, up to three attempts, dead-letter visibility, deduplication and coordinator-side output verification. **One authoritative file-backed coordinator only.** Not a transactional multi-host distributed database and not heavy AI processing.

**Phase 6 — Optional intelligence:** deterministic topic classifier runs first. Local Ollama is OFF by default; conditional low-confidence advisory labeling only after a measured passing benchmark, explicit approval, quota, timeout and circuit-breaker. No remotely accepted AI jobs, no arbitrary model tools, no model downloaded as part of tests.

**Phase 7 — Resilience:** durable running/paused/emergency interlock; a stop invalidates outstanding worker leases and prevents autonomous writes/actions; manual resume after diagnostics, no remote resume endpoint; private audit/metrics. This is an application-level safety state, not a process kill. Interlock file loss after activation must fail closed.

**Phase 8 — Deployment readiness:** release file hashes; checksummed backups and isolated restore drills; short cross-process continuity marker; restart-and-worker localhost drill; Hostinger preflight based partly on **operator attestations**. Manual provider restart verification remains outstanding. Do not equate CLI PID change with actual Hostinger redeployment.

**Phase 9 — Remote canary:** up to eight explicitly requested, bounded HTTPS read-only checks including admin/worker separation and identity; sanitized local hash-chained evidence. Passing fake/mock CI or loopback tests cannot certify external network or durability.

## F. Data safety and trust model

- Private operational state usually resides in `cores/gleam/.eldritch-native/` or the explicit `ELDRITCH_NATIVE_DATA`. Never commit, wipe or transform it without a reviewed backup and migration. Default file locking is only local-process coordination.
- The existing entity identity and event journal are historical system state, not disposable fixture data. Use OS temporary directories for tests and simulated topology.
- Sources are untrusted, HTTPS and explicitly approved; memory records are immutable/source-attributed. Worker credentials are different from administrator credentials.
- Fence/lease receipts and idempotency must survive reconnects; stale workers may not overwrite accepted results.
- The emergency stop must remain fail-closed through restarts, crashes and lost files. Do not insert unsafe routes around it.
- Backup hashes and local audit chains detect ordinary corruption; they do **not** prove cryptographic nonrepudiation or prevent an attacker able to rewrite both data and digests.
- Do not run remote job submissions, arbitrary network fetches, cloud uploads, production trials, model downloads or expensive hardware tests without explicit authorization.
- Never paste, log or commit GitHub access tokens, Hostinger credentials, real bearer tokens, private worker tokens, or personal datasets.

## G. Development environment and validation

Known target: an Intel macOS development workstation; a separate older Mac mini running Windows 10 that may be offline frequently. Linux/Node support is expected for hosted artifacts.

Prerequisites: Node 20+ (Node 22 used in GitHub CI), Gleam 1.18.0 or compatible, Git, VS Code + Codex extension. Erlang/OTP is available in CI; do not try to install heavy Homebrew Erlang on the laptop unless the user approves.

In VS Code, open the **repository root**, not only `cores/gleam`, so Codex can read `AGENTS.md` and all project documents.

From `cores/gleam/`:

```bash
node --version
gleam --version
gleam build --target javascript
gleam test --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/prepare-hostinger.mjs
node host/cli.mjs ops release verify "$PWD/dist/hostinger"
```

When Erlang tools are available, additionally run `gleam check --target erlang` and `gleam test --target erlang`. If the prerequisite is absent, report that as “not run locally”, not a pass. Check GitHub Actions on every pushed commit. The scripts above are offline/local simulation, not live Hostinger validation.

To see a non-destructive local status after building:

```bash
node host/cli.mjs status
node host/cli.mjs ops doctor
node host/cli.mjs mesh status
node host/cli.mjs ai status
```

When possible use isolated `ELDRITCH_NATIVE_DATA` for first boot, tests or migration checks; inspect existing paths rather than starting a daemon that writes to someone else's live runtime directory. Stop any old `node host/cli.mjs run` process before changing compiled artifacts.

## H. First engineering milestone for Codex: Phase 10 integration hardening

**Do not merely invent a Phase 10 status file. Build and test something useful.**

1. **Repository and test audit.** Inspect branch, working tree, file ownership, compile targets and CI. Run the existing safe offline baseline; identify concrete defects, security bypasses, mismatched test assumptions, and actual missing integration capabilities. Produce a concise grounded gap report, with file paths and tests. Do not fabricate metrics or remote results.
2. **Select one high-impact integration defect or missing acceptance test** based on evidence. Priorities: reliable coordinator restart/recovery; worker protocol authentication/fencing and retry safety; interlock race behavior; scoped HTTP control-plane access; safe storage migration/integrity; package/release validation. Fix it end-to-end in real source with regression tests.
3. **Strengthen one measured real-world staging path:** develop a documented, repeatable *local* release-validation or Windows-worker harness, or an explicit Hostinger compatibility probe, depending on what the audit reveals. Keep all target environment effects disabled unless the operator authorizes them.
4. **Consolidate an actionable release checklist** with a deterministic CI criterion and unverified live requirements. Do not let successful simulated tests set `productionReady: true`.
5. **Deliver code, test results and a reviewable commit.** Update the specific relevant docs; record change scope and unresolved blockers. Recommend a PR into the latest development branch only after review; do not merge to `main`.

If fundamental errors are found, prefer fixing the earlier phase's actual runtime behavior over adding another layer. If working tree is dirty, inspect and preserve it before proceeding.

**Acceptance definition for the first milestone:** reproducible local tests pass; the selected defect/integration improvement has a meaningful failing-before/passing-after test; rollback or backward compatibility is addressed; there are no secret disclosures or unauthorized network interactions; docs distinguish simulated results from real deployment.

## I. What Codex must ask before doing

Ask for explicit authorization or missing real-world information before actions that change the user's environments:

- Hostinger hPanel credentials, app/domain name, deployment root, available Node runtime, SSH/cron/MySQL details, reverse proxy/TLS, storage placement and backups.
- Real Windows Mac mini connection details and permission to install/configure Node/Task Scheduler or test network disconnection.
- Any real local-model installation, downloads, GPU usage or inference benchmark.
- Any merge to `main`, change to repository privacy, creation of public routes, publishing a release, deployment, deleting a persistent file, destructive filesystem operations, or live external penetration tests.

Proceed without these details on isolated local tests, source changes, documentation and CI-safe proof-of-concept infrastructure. Report specific blockers.

## J. Expected reporting style

At the end of each Codex task, give:

- **What changed:** files, important behaviors and commits.
- **What was tested:** exact commands, pass/fail, omissions.
- **Security/data safety:** what data, network routes and permissions were affected.
- **What is still unverified:** physical hardware, actual hosting, external network, durability.
- **Next concrete milestone** and whether operator action is needed.

Do not claim “ELDRITCH is alive/conscious,” “fully distributed,” “hosted 24/7,” or “production-ready” without verifiable facts. The measure of progress is **functionality, resilience, and evidence**, not the number of phases or lines of code.
