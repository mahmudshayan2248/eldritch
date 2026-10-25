# Phase 28 — Working goal-directed backward-chaining intelligence

ELDRITCH now has a **self-generated goal prover that runs on its actual persistent
development knowledge**. It derives conclusions by working backward from an
explicit goal through symbolic rules, then locates the exact accepted fact
records that establish each premise.

The proof is not just displayed: its result can **authorize actual experimental
telemetry processing**. Incorrect or incomplete proof chains do not pass that
gate.

## Open ELDRITCH's generated code

- [Backward-chaining engine](https://github.com/mahmudshayan2248/eldritch/blob/assistant/self-evolution-state/generated/generate-backward-chainer.mjs)
- [Generated source diff](https://github.com/mahmudshayan2248/eldritch/blob/assistant/self-evolution-state/generated/generate-backward-chainer.diff)
- [All accepted code](https://github.com/mahmudshayan2248/eldritch/tree/assistant/self-evolution-state/generated)

## Implemented components

`intelligence-proof-synthesis.mjs` compiles a standalone reasoning engine into
ESTree and emits a real JavaScript module. The engine supports ground goals,
rule-head variable unification, recursive backward premise expansion, proof
trees, deterministic fact selection, confidence thresholds, cycle protection
and bounded work/depth budgets. The emitted program is a constrained synthesis,
**not** open-ended arbitrary algorithm invention.

`evolution-fixtures/backward-chain-oracle.mjs` independently calculates forward
logical closure for randomized capability records. It compares proved and
unproved goals, validates actual fact indexes and rule substitutions, tests
cyclic dependencies, and verifies that bounded searches do not claim unfounded
proofs.

`intelligence-proof-runtime.mjs` retrieves only the accepted, hash-verified
generated program from the experimental state. It executes the code in a
read-only, no-network Docker container. A separate trusted verifier checks
every proof node against the original fact record, rule head and premises,
confidence values and provenance indexes.

`intelligence-capability-runtime.mjs` now calls the generated prover as an
**eligibility gate** before allowing an accepted numeric reducer to analyze
ELDRITCH's real development benchmark readings. It still independently checks
the numeric output afterward.

## Actual verified inference

The observed GitHub run proved this real goal:

```json
{
  "subject": "cap-1cbed6f46763811befd1",
  "predicate": "can-process",
  "object": "performance-metrics"
}
```

The goal was proved through two rule layers, seven inference steps and five
specific persistent fact indexes: `102, 103, 104, 105, 106`.

Those five facts establish that the verified generated module implements a
numeric array transformation, filters all values, preserves identity, computes
a sum and does not deduplicate. A derived rule identifies it as a valid
telemetry reducer; another derives its ability to process performance metrics.

This conclusion was independently checked against the 2,472 stored facts in
the experimental development graph.

## Commands

From `cores/gleam` with Docker available and a local copy of the
persistent experimental store:

```sh
node host/intelligence-development-cli.mjs audit-reasoning /path/to/store

cat >/tmp/eldritch-proof-request.json <<'JSON'
{
  "goal": {
    "subject": "cap-1cbed6f46763811befd1",
    "predicate": "can-process",
    "object": "performance-metrics"
  },
  "options": {
    "maxDepth": 6,
    "maxSteps": 256,
    "minConfidence": 1
  }
}
JSON
node host/intelligence-development-cli.mjs prove-goal \
  /path/to/store /tmp/eldritch-proof-request.json

node host/intelligence-development-cli.mjs telemetry /path/to/store
```

The remote GitHub Actions workflow runs the same checks on hosted Linux.
Your MacBook does not need to remain online.

**Scope:** This first generated prover supports grounded goals and rules whose
premise variables are bound by the rule head. Rules requiring unbound
existential variables, unrestricted logic programming, semantic language
understanding, and arbitrary rule synthesis are separate future work.
Never mistake `unproved` for `false`; bounded searches can return
`budget-exhausted` when a proof might exist beyond the configured limits.

Generated modules remain isolated in the experimental store. They do not
automatically update production.
