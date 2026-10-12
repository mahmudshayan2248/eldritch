# ELDRITCH — Repository Agent Instructions

You are contributing to **ELDRITCH**, a private, code-first persistent adaptive software organism. This is **not a chatbot, a sentient being, a crawler of arbitrary websites, or an LLM-dependent agent**. Prefer tested deterministic algorithms; use local AI only after a measured capability gap and explicit operator opt-in.

## Repository context

- The canonical vision, boundaries, and objectives are in `Eldritch_MASTER_PLAN.md`.
- **Start work on this branch by reading `docs/CODEX_HANDOFF.md`.** Read specific phase runbooks in `docs/PHASE*_*.md` when modifying those components; do not automatically read every document for a small unrelated edit.
- Latest cumulative development base: `feature/phase9-canary`. This `codex/phase10-integration` branch inherits all earlier prototypes. `main` is not yet the native Gleam implementation.
- Active workspace: `cores/gleam/`. Gleam source is in `src/` and `test/`; Erlang/OTP demonstrations are in `beam/`; the supported operational coordinator, worker, memory, tasks, and CLI are in `host/*.mjs`. The Node runtime uses **compiled Gleam JavaScript** at `build/dev/javascript/`.
- Existing private persisted organism state and journals are precious: do not remove, reset, rewrite, commit, or casually migrate `.eldritch-native/` or `ELDRITCH_NATIVE_DATA`. Use isolated temporary directories for tests.
- The real Hostinger Business deployment, physical Windows Mac mini onboarding, uptime, storage persistence, and real remote canary have **NOT** been validated. Do not say they are deployed or production ready.

## Engineering contract

1. Inspect the current working tree and test baseline before substantive changes. Preserve and report pre-existing edits; do not use `git reset --hard`, force push, or destructive cleanup.
2. For substantial changes, make a short implementation plan, then **implement code, tests, docs, and honest verification evidence**. Prefer small, reviewable commits; report commit IDs.
3. Run `gleam build --target javascript` before Node tests when compiled Gleam imports may be affected. Run `gleam test --target javascript`, `node --test host/*.test.mjs`, and `node scripts/validate-topology.mjs` for runtime work; run Erlang target tests when Erlang is installed. CI additionally tests both targets.
4. Preserve the stable organism identity, event replay/idempotency, content hashes/provenance, approved-only data sources, lease fencing, fail-closed operator interlock, explicit rollback/approval gates and bounded persistence.
5. Remote content, worker messages, model output and downloaded data are **untrusted**. Validate schemas, authenticate roles, constrain network destinations, limit payloads and resource use, and avoid secret exposure in logs or Git history.
6. No new shell/eval/arbitrary-code worker actions; no automatic source discovery, self-rewriting code, uncontrolled replication, or unsupervised deployment. Any high-impact external side effect needs a separate operator approval and safe recovery path.
7. Do not assume single-host JSON filesystem locks are distributed consensus or transactional cross-host storage. Multiple writable coordinators require a real transactional backend.
8. Do not enable AI, download models, install large dependencies, change Hostinger settings, contact a production endpoint, or connect/restart the Mac mini without explicit user authorization. Never invent test results or live availability.
9. Do not deploy, merge to `main`, publish the repository, alter credentials, or delete prior state without explicit user approval. Propose a PR when milestones pass.
10. Where a requirement is unverified due to missing accounts, hardware, permissions or access, implement a safe offline path if useful, report the precise blocker and provide a minimal operator test.

## Quick verification

From `cores/gleam/`:

```bash
gleam build --target javascript
gleam test --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/prepare-hostinger.mjs
node host/cli.mjs ops release verify "$PWD/dist/hostinger"
```

Node 20+ and Gleam 1.18.0 are expected. The user's macOS development machine may not have an Erlang runtime; do not assume Homebrew installation is authorized.

**Current priority:** deliver the first real, deployable and testable single-coordinator integration, not additional nominal “phases.” Use the backlog and acceptance gates in `docs/CODEX_HANDOFF.md`.
