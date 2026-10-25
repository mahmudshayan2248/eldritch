# ELDRITCH: generated code doing real work

This development branch includes a **genuinely consumed generated software module**.
It is not limited to generating small standalone numeric or string functions.

## 1. ELDRITCH wrote its own development scheduler

The `generate-development-scheduler` experiment compiles a standalone
multi-function JavaScript module (about 5.6 KB) from a bounded ESTree
planning grammar. It contains experiment-history analysis, retry penalties,
objective dependency handling, risk limits, resource budgeting, novelty
prioritization, deterministic task ranking, and a structured decision trace.

The module is tested against an independent trusted implementation using
more than 160 varied cases in a read-only, network-disabled Docker container,
plus ELDRITCH's core regression checks.

After acceptance the operational *experimental development supervisor* invokes
the accepted generated scheduler **inside Docker** to select which actual
next source-code experiment to attempt. Each selected objective is recorded
in the persistent hash-chained journal together with
`selectionEngine: "docker-verified-generated-scheduler"`, the scheduler's
source SHA-256 digest and its priority queue. It is therefore possible to
prove that accepted generated code influenced actual development decisions.

The scheduler is restricted to ELDRITCH's experimental development service,
not the production coordinator or deployed workers.

## 2. ELDRITCH uses generated utility code on real input

`host/intelligence-capability-runtime.mjs` finds accepted source in the
versioned experiment journal, verifies its SHA-256 digest, checks the input
type against its tested contract, and executes it in a disposable Docker
container without network access. It returns the real output.

The `telemetry` command selects a verified, ELDRITCH-generated numeric
reducer and applies it to **real historical benchmark readings** from the
experiment journal. Its output is independently checked against a trusted
native sum. The sum of per-objective medians is heterogeneous diagnostic data,
not total elapsed wall-clock time or a combined system-speed measurement.

## 3. Inspect the actual generated source on GitHub

The separate `assistant/self-evolution-state` branch publishes all accepted
`candidate.mjs` modules and their diffs as readable text files under
`generated/`. The accompanying `generated/manifest.json` preserves each
module's source hash, behavior-case count and objective.

- Browse: `generated/README.md`
- Larger real module: `generated/generate-development-scheduler.mjs`
- Detailed change: `generated/generate-development-scheduler.diff`

You can view these directly in GitHub's code browser. No ZIP extraction is
needed.

## 4. Reproduce operational behavior

With Node 20+, the repository dependencies installed, and the documented
local Docker runtime available, from `cores/gleam` run:

```sh
node host/intelligence-development-cli.mjs inspect /path/to/store
node host/intelligence-development-cli.mjs plan /path/to/store
node host/intelligence-development-cli.mjs capabilities /path/to/store number-array
node host/intelligence-development-cli.mjs telemetry /path/to/store
```

To execute any verified generated function on useful numeric or text data:

```sh
printf '[4,8,15,16,23,42]\n' > /tmp/eldritch-data.json
node host/intelligence-development-cli.mjs apply \
  /path/to/store cap-1cbed6f46763811befd1 /tmp/eldritch-data.json
```

The fixed capability ID above denotes an experimental numeric
`all → identity → sum` implementation. It returns `108` on this input.

GitHub Actions runs `plan`, `telemetry`, and source publication against the
persisted store on hosted Linux, so a powered-on personal Mac is not required.

## Current boundaries

ELDRITCH still uses bounded typed grammars for synthesis; none of these
experiments demonstrates unrestricted invention of arbitrary algorithms.
A successful module is always verified before becoming an experimental head.
No generated module is automatically deployed to production.

See `docs/self-evolution/REMOTE_RUNNER.md` for the job and state branches.
