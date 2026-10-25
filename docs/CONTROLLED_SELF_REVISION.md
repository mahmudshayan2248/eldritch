# Controlled code self-revision

ELDRITCH may propose changes to its intelligence modules, but proposals are
not source mutations. `intelligence-self-revision.mjs` verifies the expected
SHA-256 of the original source, limits changed size, and restricts candidate
paths to `cores/gleam/host/intelligence-*.mjs`. It never writes to disk.

`intelligence-revision-evaluator.mjs` compares externally supplied baseline
and candidate measurements. Both must pass tests; the candidate must meet
the minimum quality improvement and avoid unacceptable p95 latency regression.
These measurements are *claims supplied by a caller*, not independently
verified by this evaluator. Never use them alone to authorize code execution.

Promotion protocol:
1. Generate a revision proposal from an operator-reviewed objective.
2. Independently verify provenance and inspect the exact source diff.
3. Build and test the candidate in an isolated disposable worktree.
4. Run the full Node/Gleam regression suite and reproducible benchmarks.
5. Require explicit operator approval before committing, merging, or deploying.
6. Retain a rollback commit and do not modify running source in place.

The existing coordinator identity, interlocks, lease fencing, and durable
state are outside the permitted proposal paths. No background self-editing
loop, automatic patch application, or unsupervised deployment exists.

## First automated improvement laboratory

`host/intelligence-improvement-lab.mjs` searches two audited tie-break
implementations for the decision ranking kernel. It uses a seeded corpus,
checks ordering against the existing oracle, measures p50/p95 latency,
and creates a source-hash-checked proposal only if the candidate preserves
observed behavior and beats the baseline in the measured p95 run.

```sh
cd cores/gleam
node --test host/intelligence-improvement-lab.test.mjs
node host/intelligence-improvement-lab-cli.mjs 256 50
```

This is **bounded algorithm selection**, not arbitrary program synthesis.
It does not apply patches, start child processes, contact GitHub, or run
untrusted generated code. Microbenchmark wins can be noise; the candidate
must pass isolated and full regression suites, larger held-out corpora,
and operator review before any code changes are approved.

## Held-out correctness and immutable experiment evidence

The original tie-break optimization is now subject to a separate seeded
verification corpus and exhaustive pairwise comparisons, including Unicode
and mixed-case identifiers. Lexicographic comparison is not generally
equivalent to locale-aware comparison, so a faster but behavior-changing
candidate must be rejected even when the original microbenchmark passes.

To run the bounded experiment and write a new evidence record:

```sh
cd cores/gleam
node --test host/intelligence-heldout-verifier.test.mjs host/intelligence-improvement-lab.test.mjs
node host/intelligence-experiment-cli.mjs ./experiment-evidence-001.json 256 50
```

The evidence output uses exclusive file creation to avoid overwriting a prior
record. It is a local experiment artifact, not authorization to patch, merge,
deploy, or restart the coordinator. Do not store evidence in the runtime
identity/journal directory. Source mutation and isolated candidate execution
remain separate future engineering tasks.
