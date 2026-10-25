# Experimental autonomous development

This is a bounded code-native development engine, independent of operational workers. It automatically promotes validated modules into a versioned experimental store. It never overwrites the coordinator source tree or deploys anything. No model or AI API is required.

Prerequisites: Node 20+, Gleam 1.18+, Docker's local Unix socket, and npm dependencies. On Linux, container isolation uses network namespace separation, a read-only filesystem and mount, an unprivileged UID, dropped capabilities, no new privileges, PID/memory/CPU limits and an external timeout. Execution fails closed when Docker is unavailable. Containers still share the host kernel; this is not a hostile-code proof or a VM boundary.

From `cores/gleam`:

```sh
npm ci --ignore-scripts
gleam build --target javascript
docker pull node@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205
node scripts/self-evolution-demo.mjs /tmp/eldritch-demo-unique-directory
node host/intelligence-development-cli.mjs inspect /tmp/eldritch-demo-unique-directory
node host/intelligence-development-cli.mjs resume /tmp/eldritch-demo-unique-directory
node host/intelligence-development-cli.mjs knowledge /tmp/eldritch-demo-unique-directory
node --test host/intelligence-development.test.mjs
```

Use a fresh directory for before/after knowledge measurements. Reusing a directory resumes completed work and preserves rejected hashes. Runtime measurements vary; a candidate can legitimately fail the speed gate on another machine. `summary.json` reports actual outcomes, not expected successes. Rejected strategies are not retried with the same source digest; exhausted objectives require a new versioned registry objective for another search.

The inspector parses host modules into ESTree, inventories imports, hashes and test-file presence, and detects missing capabilities in its strategy registry. This is not semantic understanding of the entire repository or measured line coverage. Evidence feeds `chooseAction`, `planObjective`, and the symbolic forward reasoner. Structured objectives include criteria, tests, dependencies, risks and resource budgets.

The synthesizer operates on parsed trees, constructs new programs from reusable templates, renames a narrowly validated scope, fuses loops, and constructs a predicate index in the existing reasoner. It does not require a supplied string patch. Its grammar and mutation registry are intentionally finite. `seed` reproducibly controls candidate ordering; this is not genetic programming.

Each attempt retains original and generated source, a real Git diff, independent oracle results, timings, RSS, regression output and provenance. The trusted oracle uses stable-order cases, an independent Floyd-Warshall algorithm for graph reachability, a chain-closure oracle for inference and ranking contract cases. Candidate planner/reasoner revisions also replace the corresponding module for containerized core regression tests. A separate host regression run protects the development controller. Correctness gates precede timing gates; performance cannot rescue incorrect behavior.

`experiments.jsonl` is fsynced and hash chained. Recovery preserves incomplete final bytes separately, truncates only that uncommitted tail, rejects corruption in committed records, verifies accepted artifacts and rebuilds `heads.json`. It is integrity detection, not protection against an attacker rewriting all records and hashes. Local single-writer locking uses the existing stale-PID lock; it is not distributed coordination. `rollbackDevelopment` removes the selected experimental head or restores the earlier accepted head, retaining source artifacts.

Knowledge ingestion accepts explicit JSON fact documents beneath an approved local root, limits payloads, tracks source content hashes, removes duplicates, retains confidence, and quarantines low-confidence claims and functional-predicate contradictions. It treats references as data. Confidence is supplied by the reference, not independent fact verification. Facts enable forward inference and unlock an objective unavailable before ingestion. Eight categories are recognized, but only the algorithms fixture is demonstrated.

The supervisor bounds iterations, disk, candidate memory/CPU/time, tracks progress and resumes from its journal. It is synchronous: signal callbacks cannot interrupt a running batch promptly; Docker timeouts bound individual subprocesses. Durable asynchronous shutdown, memory monitoring of the controller, transactional distributed scheduling, and broad source-analysis-driven objective invention remain future work.

See [the implementation report](IMPLEMENTATION_REPORT.md) and [canonical experiment evidence](evidence/verified-experiments/summary.json). Preliminary diagnosis runs are retained separately and must not be confused with the final candidate-specific regression run.
