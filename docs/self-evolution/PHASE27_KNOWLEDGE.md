# Phase 27 — Generated, verified, operational knowledge retrieval

ELDRITCH now synthesizes a knowledge-graph engine, verifies it against an
independent oracle inside Docker, promotes the accepted module to its durable
experimental store, and actually queries that store with the generated code.

## Real deliverables

- `host/intelligence-knowledge-synthesis.mjs`: bounded ESTree program synthesis
  of independent indexed/scanning knowledge engines. Generated modules provide
  fact indexing, exact multi-field query, confidence thresholding, bounded
  pagination, evidence-bearing shortest graph paths and graph statistics.
- `host/evolution-fixtures/knowledge-index-oracle.mjs`: independently
  implemented query and shortest-path reference. Verifies hundreds of
  deterministic seeded graph cases, validates cited edge indexes and rejects
  invalid requests. Runs on the test runner, not inside generated code.
- `host/intelligence-knowledge-runtime.mjs`: loads only an accepted
  `generate-knowledge-index` snapshot whose SHA-256 matches the append-only
  experiment journal. Runs generated code in read-only, no-network Docker;
  independently checks returned facts, statistics and proof paths.
- `host/evolution-fixtures/knowledge-index-runner.mjs`: read-only JSON
  adapter inside the isolated execution environment.
- `host/intelligence-knowledge-index.test.mjs`: generator, wrong-source
  rejection, independent oracle, persistent-store queries, factual proof
  retrieval, CLI and code-tampering tests.
- `host/intelligence-development-cli.mjs`: adds `query-knowledge` and
  `audit-knowledge` commands.
- GitHub Actions: recovers the real experiment journal and fact graph,
  runs the self-generated engine, checks an actual generated capability's
  evidence, records fact count, cited indexes and module digest, then
  persists the new store state.

## See actual code ELDRITCH wrote

- [Knowledge-graph engine](https://github.com/mahmudshayan2248/eldritch/blob/assistant/self-evolution-state/generated/generate-knowledge-index.mjs)
- [Source diff](https://github.com/mahmudshayan2248/eldritch/blob/assistant/self-evolution-state/generated/generate-knowledge-index.diff)
- [All accepted generated code](https://github.com/mahmudshayan2248/eldritch/tree/assistant/self-evolution-state/generated)

## Reproduce useful queries

From `cores/gleam`, with the original durable store and Docker:

```sh
node host/intelligence-development-cli.mjs audit-knowledge /path/to/store

cat >/tmp/eldritch-knowledge-request.json <<'JSON'
{
  "query": {
    "predicate": "implements",
    "category": "eldritch",
    "minConfidence": 1,
    "limit": 20
  }
}
JSON

node host/intelligence-development-cli.mjs query-knowledge \
  /path/to/store /tmp/eldritch-knowledge-request.json
```

The query returns genuine persistent facts with original fact indexes and
`sourceHash` fields, not synthesized descriptions. The audit chooses a
previously accepted numeric capability and independently verifies a
one-hop `implements` evidence path.

The experiment runner keeps a finite budget and does not merge generated
code into production. The generated index supports exact facts and path
reasoning; it is not yet a general natural-language question-answering model
or an unconstrained inference engine.

## Checkpoint

An observed successful GitHub job processed 2,472 real persistent facts,
located 5 facts about an accepted capability, and proved a one-hop
`implements` relationship with the independently checked source fact
index. For current totals use the latest GitHub Actions summary and the
`assistant/self-evolution-state` branch.
