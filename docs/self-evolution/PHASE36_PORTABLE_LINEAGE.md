# Phase 36 — Portable verifiable execution lineage

Phase 36 exports a completed proof-authorized numeric DAG into a portable
JSON evidence bundle that can be checked without access to the original
experiment store, Docker, or GitHub.

The exporter requires a fully completed batch, independently audits all
generated-code execution receipts and dataflow bindings, and reconstructs
each task's literal inputs, verified parent-output bindings, resolved input
digest, output digest, accepted source digest, proof-engine digest, and
journal sequence numbers.

The offline verifier checks:

- SHA256 integrity of the entire portable bundle.
- Bounded, acyclic dependency edges and explicit dataflow bindings.
- Exact reconstruction of every derived numeric input from prior outputs.
- Independent numerical recomputation of every sum.
- Chronological proof of predecessor completion before child reservation.
- Presence and consistency of source/proof digests, evidence indexes and
  execution receipts.

## Commands

```sh
cd cores/gleam
node host/intelligence-development-cli.mjs batch-export-lineage \
  STORE BATCH_KEY > lineage.json
node host/intelligence-development-cli.mjs verify-lineage \
  STORE lineage.json
```

The verifier does not need the original store; the CLI's STORE argument is
only required by the shared command-line interface.

GitHub Actions exports the real five-task Phase 35 dataflow graph, verifies
outputs `[12,17,15,39,100]`, and checks that a modified result is rejected.

**Important trust distinction:** SHA256 protects against accidental changes
and undetected edits relative to a separately trusted root hash. An attacker
able to rewrite the entire bundle can recompute its hash. The offline
verifier checks structural, numeric and receipt consistency, but cannot
cryptographically attest that the cited generated code actually ran in
Docker without a trusted signed attestation. Nor does it independently
rerun the accepted generated proof engine.

This phase is a practical provenance and reproducibility capability, not
a claim of tamper-proof remote attestation or general-purpose AI reasoning.
