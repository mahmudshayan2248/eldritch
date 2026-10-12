# ADR-0001 — Native ELDRITCH core on Gleam

**Status:** Accepted experimentally on feature branch (2026-10-12)
**Scope:** Alternative to Python Genesis; main branch remains unchanged.

## Decision

ELDRITCH's long-lived digital organism will be **primarily written in Gleam**.
Gleam targets both JavaScript and Erlang/OTP. Its type system lets us encode
states and invariants without tying all behavior to one host runtime.

The organism is a pure, deterministic state transition system, not an LLM or
a self-modifying executable. The host supplies time, disk, network transport
and orchestration. **No AI dependency is necessary for Genesis.**

## The architecture

\`\`\`text
           AUTHORIZED INPUTS / OPERATOR / SELECTED FEEDS
                             |
                      [POLICY WARD]
                             |
    +--------------------------------------------------+
    |     ELDRITCH CORE (Gleam, dual-compiled)          |
    |                                                  |
    |  Organism          Memory            Observatory |
    |  State reducer     Facts + provenance Classification|
    |                                                  |
    |  Clock             Evolution         Ward         |
    |  Pure scheduling   Bounded mutation  Approval     |
    +--------------------------------------------------+
                    |               |
        JavaScript target      Erlang target
                    |               |
            Node.js adapter     Erlang/OTP adapter
          fs, journal, API    supervisor/gen_server
                    |               |
           Localhost/Hostinger  Future BEAM VPS
                    |
         Optional future Rust workers and AI adapter
\`\`\`

The same Gleam sources must compile and pass tests for both targets.
Their IO layers are intentionally separate: Node's standard library
cannot run on the BEAM, and BEAM OTP APIs do not exist in Node.

## Working modules

- **Organism:** identity, energy, heartbeat, discoveries, quarantine,
  recovery and hibernation. Events replay deterministically.
- **Ward:** allowlisted commands and explicit approval boundaries.
- **Clock:** immutable recurring schedules and missed-period coalescing.
- **Memory:** bounded, source-attributed and revisioned facts.
- **Observatory:** deterministic fingerprint-change classification.
- **Evolution:** bounded numerical genome mutation and fitness evaluation;
  no executable self-modification.
- **Node host:** durable local identity, append-only JSONL journal,
  restart replay, per-process exclusive lock, local API with bearer token,
  interval tasks, backups, and CLI.
- **BEAM host:** OTP process supervision and an Erlang gen_server that calls
  the compiled Gleam core. It demonstrates supervision and restart; durable
  BEAM persistence and distributed nodes are future milestones.

## Deployment rules

1. **Localhost first.** Build and test both targets before using public
   infrastructure. Python Genesis continues independently.
2. **GitHub private branch.** CI must pass Gleam JavaScript, Gleam Erlang,
   Node integration and Erlang supervisor smoke.
3. **Hostinger shared hosting.** The JavaScript output may be hosted as a
   Node app *only after* checking Hostinger's actual Node runtime support,
   process lifecycle, job scheduling and file persistence. A cron-style
   bounded tick is the preferred first deployment approach.
4. **VPS optional.** A VPS would enable a genuine continuous OTP process
   tree. We must not claim such availability from shared hosting.
5. **Mac mini optional worker.** Future workloads can be leased when the
   Mac mini reconnects; loss of the worker must not affect canonical memory.
6. **Persistent state requires migration.** The JSONL adapter is local
   single-node persistence, not a distributed data store. Before multiple
   writers or cloud replication, design a database-backed event journal
   with transactional idempotency and explicit schema versioning.

## Security / safety

The core cannot issue arbitrary shell commands, self-deploy new code,
or enroll external servers. Experimental mutation changes numerical
settings in bounded ranges, not executable source. External effects require
host policy, credentials and least-privilege boundaries. API defaults to
localhost and requires a token for non-health endpoints. Observations must
originate from registered permitted sources when internet retrieval is added.

## Later language integrations

**Rust:** cryptographic verification, secure parsers and measurable CPU
hotspots. Access through well-specified ports or NIFs only when justified.

**Prolog:** isolated symbolic queries generated from permissioned facts.
Prolog does not override the policy ward.

**Haskell:** optional specification/testing of critical invariants, not
required as another production runtime without measured advantage.

**Python:** retained as legacy Genesis and, later, a swappable local-AI
inference endpoint if deterministic code cannot satisfy a defined task.

## Trade-offs

**Benefits:** Uncommon, expressive language; strong types; reproducible core;
BEAM concurrency path; Node compilation for inexpensive hosting.

**Costs:** Smaller ecosystem; less common developer tooling; separate host
adapters; increased CI matrix; nontrivial shared-hosting constraints.
Combining languages does not itself create intelligence or reliability.

## Acceptance gate for merging to main

- Both compiler targets typecheck and pass all Gleam tests.
- Node journal replays after restarts and rejects duplicate ticks.
- OTP smoke confirms supervision restarts a crashed process.
- A recovery/backup path is documented and tested.
- Existing Python Genesis remains unchanged.
- Deployment constraints are stated honestly; Hostinger remains unverified.
