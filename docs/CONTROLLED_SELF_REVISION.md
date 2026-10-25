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
