# ELDRITCH — Phase 4: Controlled Evolution

**Status:** Implemented on the private branch `feature/phase4-evolution`. The
macOS host and Hostinger deployment are not automatically changed.
The feature is opt-in: experiments do not start automatically.

## Scope

ELDRITCH can now:

- Generate seeded, reproducible mutations through the Gleam core;
- Simulate candidate configurations against fixed training AND held-out
  synthetic event traces (dataset hash and evaluator version are persisted);
- Reject candidates that degrade the defined false-positive/false-negative
  constraints or do not exceed a required training-score improvement;
- Store up to 32 experiment reports with fingerprints and complete scores;
- Verify the report by replaying the exact original seed and baseline;
- Stage a candidate for operator review WITHOUT changing the active values;
- Run a **read-only shadow forecast** for current enabled sources,
  rule count, and queued-task volume; reject >10% estimated extra requests,
  >10,000 estimated requests/day or invalid attention budgets;
- Require explicit, separate stage, shadow, approve and promote commands;
- Preserve the previous active configuration for explicit rollback;
- Maintain a chained, locally integrity-checked audit trail;
- Back up the evolution control state along with the prior Phases 1–3 data.

The experiment sandbox is **pure in-process simulation with a fixed dataset**.
It is not an OS-level or container isolation boundary. It cannot execute
user-provided code or make network calls. No real-world model-training,
self-rewriting source files, or unreviewed production deployment is included.

## Activate locally

Stop an existing `node host/cli.mjs run` process using Ctrl+C.

```bash
cd ~/Desktop/eldritch-native
git fetch origin
git switch feature/phase4-evolution
git pull --ff-only origin feature/phase4-evolution
cd cores/gleam

gleam test --target javascript
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs lab status
```

This branch starts from all previous Phase 1–3 changes.

## Operate the laboratory

Start a deterministic bounded search with 16 candidates:

```bash
node host/cli.mjs lab run 13 16
node host/cli.mjs lab list
```

Copy a **proposed** experiment's 24-digit hexadecimal `id` from the output:

```bash
node host/cli.mjs lab inspect EXPERIMENT_ID
node host/cli.mjs lab verify EXPERIMENT_ID
node host/cli.mjs lab stage EXPERIMENT_ID
node host/cli.mjs lab shadow EXPERIMENT_ID
```

The active configuration is still unchanged. Review the held-out results,
resource forecast, and approved source list. The shadow result estimates
resource use without actually running the candidate on live traffic.

Only if you accept those results, use these explicit acknowledgement words:

```bash
node host/cli.mjs lab approve EXPERIMENT_ID I_APPROVE_PROMOTION
node host/cli.mjs lab promote EXPERIMENT_ID PROMOTE_NOW
node host/cli.mjs lab status
node host/cli.mjs lab audit
```

To undo the most recent promotion:

```bash
node host/cli.mjs lab rollback ROLLBACK_NOW
```

Rollback restores the previous genome with a **new monotonic revision**,
so stale experiments cannot use their earlier approval to promote.
You may also cancel an experiment before promotion:

```bash
node host/cli.mjs lab cancel EXPERIMENT_ID
```

If a feed or rule changes after a shadow forecast, rerun
`lab shadow EXPERIMENT_ID`; this clears any earlier approval and requires
a fresh approval. Shadow reports also expire after 24 hours.

## Whitelisted genome (no executable instructions)

| Variable | Initial value | Allowed range | Actual effect after promotion |
|---|---:|---:|---|
| `observationMs` | 600000 (10 min) | 300000–3600000 | Minimum reservation interval for each approved source; never overrides that source's stricter own interval |
| `anomalyThreshold` | 80 | 50–99 | Evaluated in deterministic synthetic scenarios; *not yet connected to the live anomaly classifier* |
| `attentionBudget` | 20 | 1–100 | Maximum local Phase 3 task-cost budget in each execution cycle |

A single Gleam mutation changes each parameter by at most a small fixed
step and clamps it within the bounds. The adaptation mechanism cannot add
new network sources, new executable actions, rules or credentials.

## How scoring works

Scenarios model timestamped observations, severity and known actionable
labels. A candidate is scored for correctly reported actionable signals,
false alarms, missed actionable signals, simulated polling work, and
detection delay.

Training and holdout scenarios are separate. Acceptance requires positive
training-score improvement with a margin of at least 1% of the baseline
absolute training score (or one point), non-decreasing held-out score,
and no higher false-alarm or missed-event counts in either partition.

**Limitation:** This tests the programming machinery, not real-world
prediction quality. The fixed dataset can be overfit. Future versions
should use sourced, held-out historical feeds with privacy protection and
manual labeling where appropriate.

## Durability, audit and governance

The single file `ELDRITCH_NATIVE_DATA/evolution-control.json` is changed
with atomic replacement inside the preexisting exclusive runtime lock.
It contains active revision, last 32 rollback snapshots, up to 32 experiment
reports and up to 128 audit entries. Capacity limits fail closed: archival
is needed before exceeding them. Backups include this file.

The audit chain detects accidental modifications and unsophisticated
tampering, but it is *not* cryptographic nonrepudiation: anyone who can
write to the state file can rewrite the chain. Keep local filesystem and
Hostinger access private.

The CLI's explicit confirmation phrases are **not authentication secrets**;
they ensure a separate, conscious operator action. Remote promotion is not
available via the HTTP control API. Authorization must be strengthened
before exposure to untrusted users or multi-node control.

If power fails during a cycle, atomic writes protect against partial
configuration-document replacement, but durable crash recovery and
cross-filesystem replication require further engineering and testing.

## Test and deployment status

```bash
gleam check --target javascript
gleam check --target erlang
gleam test --target javascript
gleam test --target erlang
node --test host/*.test.mjs
node scripts/prepare-hostinger.mjs
```

GitHub Actions runs these checks (and a packaged-hosting smoke test) on
the Phase 4 branch. This does **not** constitute production Hostinger
deployment or real-world performance validation.

## Next-phase expansion

Before distributed Phase 5 workers: define authenticated job leases,
durable queue / transaction semantics, cross-host fencing, zero-trust
credentials, restore drills and operator review for external actions.
Move shared storage to a transactional database before high task volume.

**No LLM or AI model is required for this phase.**
