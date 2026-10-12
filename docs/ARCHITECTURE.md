# Genesis — System Architecture (v0.1)

ELDRITCH is a *code-first experimental infrastructure*, not a trained AI
model or a claim of consciousness. This implementation is deliberately
small enough for a developer laptop and uses Python's standard library.

## Execution graph

\`\`\`text
                       operator CLI / token-protected API
                                    |
                                 Runtime
                                    |
                      +-------------+-------------+
                      |                           |
                 Scheduler                  Source registry
                      |                           |
                      +------------+--------------+
                                   |
                            SQLite job queue
                                   |
                     Leased worker / retry engine
                         |       |        |
                    Observer   Rules   Experiment lab
                         |       |        |
                      Journal   Jobs   Journal + results
                         |
                  Observation store
                         |
                     Rules engine
                         |
                       Graph
\`\`\`

## Persistent data

Single SQLite database stored under ELDRITCH_DATA_DIR:

- **meta:** schema version and stable entity identity.
- **events:** append-only event log; unique optional idempotency keys.
- **jobs:** pending/running/done/dead states, leases, retries, and dedupe keys.
- **schedules:** recurring task definitions; missed periods coalesced.
- **sources:** only explicitly registered feeds, disabled until enabled.
- **observations:** one row per source and stable entry identifier.
- **rules/rule_firings:** allowlisted event triggers and durable action receipts.
- **graph_nodes/graph_edges:** simple explainable projections with evidence IDs.
- **experiments:** deterministic numeric genome experiments and result traces.

SQLite write-ahead logging allows concurrent readers; each logical
operation opens an independent database connection. Online backup uses
SQLite's backup API rather than copying the database file while active.

## Time model

Jobs use UNIX timestamps and interval schedules rather than calendar
time zones. The application should use UTC timestamps for display.
Cron-triggered deployments run one bounded tick and exit. A local
process may run a continuous loop. A job may be retried after a lease
expires; handlers must be idempotent where side effects are involved.

## Observation pipeline

Only feed URLs that an operator registers are fetched. The network
client requires HTTPS, checks resolved IPs are publicly routable,
connects to a validated address, verifies the TLS hostname, does not
follow redirects, and caps response size. Feed entry links are stored
as strings: they are **not** automatically visited. XML DTDs are
refused and the number of items per response is bounded.

## Adaptive behavior

Rules are explicit allowlists mapping selected journal events to
selected job types. Experiments use reproducible numerical search,
not executable code changes. Source observations are projected into a
basic knowledge graph, with evidence tied to observation IDs.

## Operator controls

- No public interface is exposed by default (127.0.0.1 only).
- HTTP API writes require a bearer token.
- Unsupported task types cannot be enqueued.
- Disconnecting optional workers cannot destroy the persistent state.
- Changes to production code require normal reviewed Git commits.

## Expansion constraints

Do not switch to Postgres, NATS, Redis, Docker, cloud workers, or AI
until benchmarked workload or deployment restrictions justify it.
The shared Hostinger plan's actual process/cron capability must be
verified before claiming any continuous hosted execution.

## Technical debt for later phases

- Schema migrations and deployment-safe rollback plan.
- Automated structured metrics, log retention, and alerts.
- More complete rules DSL and change-aware observations.
- Distributed worker authorization and secure remote coordination.
- Multi-tenant permissions, quotas, and threat testing.
- Hostinger-specific deployment adapter after capability verification.
