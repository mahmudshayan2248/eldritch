# Compositional program discovery and verified knowledge growth

ELDRITCH no longer stops when its original six registered objectives are
completed. The experimental intelligence inspector also enumerates a typed
program grammar and identifies capabilities not yet present in its persistent
versioned store.

## What is genuinely generated

`intelligence-capability-discovery.mjs` composes independent dimensions:
six numeric input filters, six numeric transformations, optional deduplication,
and six result operators (sum, count, min, max, sorted, average). A second
string-array grammar adds six filters, five transformations and five terminal
operators (count, sorting, joining, first and last). Discovery
calculates outputs on a seeded fixture corpus and rejects behaviorally
duplicate signatures before assigning stable content-derived objective IDs.
The set has well over 100 distinct observed behaviors. Similar results on
the discovery corpus are deliberately treated as duplicates, but distinct
signatures are not proof of universally different semantics.

The existing symbolic objective selector chooses among remaining objectives.
`prioritizeCapabilityObjectives` uses accepted experimental contracts to
favor operators not yet covered, providing a small evidence-based development
priority bonus. Synthesis constructs an ESTree program via a compositional
operator grammar and generates executable JavaScript.

These are real generated modules that operate on numeric and text arrays. They are
**not** demonstrations of unconstrained arbitrary algorithm discovery,
natural-language programming, or model-based code generation.

## Evaluation and persistence

Every generated candidate is installed only in the versioned experimental
store, checked for syntax, evaluated in the established Docker environment
with no network, and tested against a separately implemented held-out
contract interpreter. The numeric checker runs 142 deterministic edge and pseudo-random cases and
the textual checker runs 141 cases, with additional timing samples. The existing core
regression suite runs independently. Failed code does not become an
accepted head. A candidate may still fail for a discovered edge case.

Every accepted contract adds five provenance-linked facts describing its
verified implementation, filter, transformation, aggregation, and
deduplication semantics. The facts are reconstructed from the
hash-chained accepted experiment journal after a restart, and are
idempotent. They are **facts about independently tested experimental
software**, not externally validated general-world knowledge.

The memory has a finite capacity; repository scaling and archive
compaction will be needed before that capacity is exhausted.

## Running and verification

```sh
cd cores/gleam
npm ci --ignore-scripts
node --test host/intelligence-capability-discovery.test.mjs
node --test host/intelligence-capability-memory.test.mjs
node --test host/intelligence-text-capability.test.mjs
node --test host/*.test.mjs
```

To run on a machine with the documented Docker isolation runtime:

```sh
ELDRITCH_EVOLUTION_ITERATIONS=24 ELDRITCH_RELOAD_NEW_ONLY=1 \
  node scripts/self-evolution-demo.mjs /path/to/persistent/experimental-store
```

The `assistant/native-intelligence-core` GitHub Actions workflow runs that
command on a hosted Linux runner with Docker. Each run restores the store
from `assistant/self-evolution-state` and persists the newly generated
artifacts and their experiment journal back to that branch.

The demo reloads all accepted heads by default. In large GitHub batches,
`ELDRITCH_RELOAD_NEW_ONLY=1` independently reloads newly accepted heads
plus one previously accepted head, without re-executing every older module.
Recovery still validates the hashes of **all** recorded accepted artifacts.

A GitHub workflow on a non-default development branch runs on matching pushes.
Scheduled continuous runs require deploying the scheduler definition on the
default branch or an external always-on dispatcher. A successful finite
GitHub run should not be described as an always-on autonomous process.
