# Phase 31 — Independent execution-ledger integrity

ELDRITCH now audits the complete proof-guided execution history before
persisting its remote experimental state.

Phase 30 records proof-backed decisions, generated-code execution and
verified results. Phase 31 adds a **separate, read-only monitor** that detects:

- Orphan outcomes that cite no preceding decision.
- Duplicate terminal outcomes for the same decision.
- Decisions with no recorded terminal outcome.
- Receipts with malformed digests, mismatched capability IDs, input hashes,
  proof-source digests, decision manifests, evidence indexes or isolation.
- Previously verified generated modules that are no longer the accepted
  current version.

The monitor distinguishes expected recorded execution failures from corrupted
receipts. It never turns an incomplete or invalid outcome into a success.
It independently reads the hash-chained experiment journal and checks each
proof-execution receipt against the original recorded decision.

## Usage

```sh
cd cores/gleam
node host/intelligence-development-cli.mjs audit-execution-ledger /path/to/store
node --test host/intelligence-execution-ledger.test.mjs
```

GitHub Actions executes this audit after its real proof-guided numeric task
and fails the workflow if it detects missing or invalid receipts.

**Scope:** The audit is an integrity and provenance check, not cryptographic
attestation against a privileged attacker who can rewrite the entire store.
It does not claim independent semantic correctness of arbitrary generated
programs; the Phase 30 execution separately checks its supported numeric sum.
