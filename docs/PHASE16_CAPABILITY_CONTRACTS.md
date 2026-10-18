# Phase 16 — Contract-first 10K source sprint

## Scope

This first Phase 16 increment adds **pure JavaScript, data-contract-driven infrastructure**, with no new remote capabilities or automatic execution privileges:

- Deterministic DAG compiler with bounded allowlisted task classes, dependency cycle rejection, explicit per-node budgets, canonical digests and concurrent waves.
- Fail-closed event replay state transitions with dependency validation, retry budgets, result receipt hashes and deterministic scheduling.
- Schema compiler to validate bounded numeric observations, boolean evidence, text metadata, structured records and fingerprints.
- Eight contract families, each containing seven executable evidence schemas: mesh, recovery, planning, memory, security, network, operations, intelligence. Each schema has 35 bounded fields; therefore 56 independently importable schemas protect 1,960 field definitions. A shared runtime validates all of them.
- Tests for every contract family and field class, plus DAG invalid inputs, tamper resistance, ordering, replay and budget checks.

**These contracts are read-only evidence shapes, not live integrations.** They do not themselves provision workers, start tasks, initiate network calls, retrieve secrets, execute model outputs or operate deployed hosts. Their high source-line volume is largely expanded schema metadata and validation wrappers; it must not be represented as equivalent to 10,000 lines of distinct execution logic.

## Verification

```sh
cd cores/gleam
node --test host/phase16-capabilities.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

Review exact addition counts in GitHub PR file statistics, comparing **Phase 16 directly against Phase 15**, not against `main`. Include only added non-generated source and tests. The calculated source total is deliberately separate from claims about runtime capabilities or integration completeness.

## Continuation

Before deploying any entity-level autonomous planning, a later change must provide explicit adapters to existing owner-approved task types, interlock enforcement, receipt persistence, budget authorization, and independent fault tests. Keep PR in draft; no merge, deployment, scheduler activation, or production worker changes.
