# Native Intelligence Core — first implementation

This milestone continues the existing Phase 26 distributed runtime without
renumbering or replacing the existing Phase 18 workflow implementation.

Implemented modules:
- `intelligence-reasoner.mjs`: bounded symbolic forward chaining, unification
  of variables, derivation traces and termination limits.
- `intelligence-planner.mjs`: deterministic dependency ordering with cycle
  detection, and risk-adjusted action ranking. Plans never execute by themselves.
- `intelligence-knowledge.mjs`: separate sourced knowledge graph stored using
  the existing atomic JSON and exclusive single-host lock.
- `intelligence-core.test.mjs`: initial reasoning, planning and decision tests.

Safety boundaries: no eval, arbitrary shell execution, unsupervised deployment,
model downloads, new network access or multi-writer coordination. Inference is
not proof of truth: it derives consequences of supplied premises. The knowledge
store requires source identifiers; trust and validation remain the caller's
responsibility. The graph is not yet wired to the command-center HTTP API.

Local validation required:

```sh
cd cores/gleam
gleam build --target javascript
node --test host/intelligence-core.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
node scripts/validate-topology.mjs
```

GitHub connector writes do not execute these tests. No benchmark measurements
are claimed. Before autonomous execution, integrate with existing job approval,
lease fencing, and interlock logic and run reproducible benchmarks on target
hardware. Future work: proof provenance, graph indexing, persisted decisions,
confidence calibration, operator UI, and measured learning loops.
