# Running ELDRITCH self-evolution without a local computer

The experimental engine runs in GitHub Actions on `ubuntu-24.04` with Node 22,
Gleam 1.18 and a Docker-isolated test environment. A powered-on MacBook or a
local Docker daemon is not required.

Workflow: [ELDRITCH Remote Self-Evolution](../../.github/workflows/self-evolution.yml).

## Workflow lifecycle

1. Check out `assistant/native-intelligence-core`.
2. Restore the experimental state, if any, from `assistant/self-evolution-state`.
3. Build the JavaScript target and pull the pinned Docker execution image.
4. Execute the existing `self-evolution-demo.mjs` against the restored store.
5. Emit the actual journal totals to the GitHub Actions run summary.
6. Upload the experimental store as a run artifact.
7. In a separate job with write permission, commit the compressed state into
   `assistant/self-evolution-state`. Generated code runs only in the read-only
   experiment job; the persistence job never executes it.

The first run starts with an empty experimental store and ingests the configured
knowledge fixture. Subsequent runs restore the same state. The append-only
journal, versioned source snapshots, accepted heads, rejected candidate hashes,
and knowledge records are preserved.

## Triggering runs

A push to the development branch that changes this workflow, self-evolution
engine modules, fixtures or the demo will start an execution.

`workflow_dispatch` is also declared, but GitHub requires manually dispatched
workflows to exist on the default branch. To enable manual dispatch or scheduled
execution reliably, merge a suitable workflow into the default branch first.
The workflow does not currently run continuously.

## Important experiment limits

The existing engine has six registered development objectives. Once accepted
or exhausted, the next invocation correctly reports no new objectives. It
must not manufacture 100 cycles by replaying identical work. Expanding the
experiment grammar, independently verified objectives, and strategy discovery
is the next development task.

The state branch is a **durable experiment store**, not the source of truth for
production deployments. No production code is automatically updated.

If GitHub disallows the persistence branch push, check repository Actions
permissions for `GITHUB_TOKEN` write access or branch rules. The experiment
artifact remains available separately for the workflow's retention window.
