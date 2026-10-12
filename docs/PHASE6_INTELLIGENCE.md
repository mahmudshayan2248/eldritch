# ELDRITCH Phase 6 — Code-First Intelligence (optional)

**Status:** Implemented as an opt-in prototype on
`feature/phase6-intelligence`. There is no bundled local AI model, GPU
dependency, cloud inference service, installation step, automatic model
download, or production Hostinger deployment.

ELDRITCH remains primarily a deterministic program. The project already
contains Gleam state machines, perception rules, durable memory, bounded
workflow/experiment controls and a single-coordinator worker mesh.
Phase 6 adds a *measurable capability-gap process* and a deliberately
narrow path to optional local inference when these algorithms abstain.

## Supported capability (and explicit limits)

**Task:** classify a short operator-provided text into exactly one of
`software`, `science`, `business`, or `general`.

Code-based classification is always attempted first. Gleam's typed policy
chooses whether an explicitly enabled, quota-permitted local model may
assist on *low-confidence* cases. The local model produces an advisory
classification **only**; it cannot add sources, run code, edit rules,
promote configurations, approve tasks, access unrelated memory, or
submit external work. Unknown/invalid/slow model outputs fall back to
the deterministic code-based result.

This is **not** an LLM-powered agent, full general intelligence or
autonomous code author. No inference is triggered automatically during
scheduled heartbeat, feed ingestion, Phase 3 behavior cycles, Phase 4
evolution, or Phase 5 mesh jobs. Only a user explicitly using
`ai benchmark` or `ai classify` can initiate a local inference request.

## Code-only mode (works on all supported nodes)

From `cores/gleam` after `gleam build --target javascript`:

```bash
node host/cli.mjs ai status
node host/cli.mjs ai gap
node host/cli.mjs ai classify "The laboratory analyzed proteins in cells"
```

This requires no Ollama server, model, GPU, internet connection or
model credentials. `ai gap` reports the deterministic classifier's
accuracy on an immutable, human-labeled synthetic benchmark with separate
training and holdout partitions.

The rule system has hand-written domain tokens and heuristic confidences.
Scores on this fixed sample cannot be generalized to real-world accuracy.

## Optional local model integration (manual setup)

This feature is only useful if you later install an Ollama-compatible
local inference server and an appropriate **locally installed model**.
The adapter uses `POST http://127.0.0.1:11434/api/generate` via local
loopback. It refuses remote inference hosts and redirect responses.

1. Ensure Ollama and the chosen model are installed on the **same machine
   where you invoke the CLI**. The Node adapter makes no attempt to install
   or download anything. Choose an available model based on actual
   hardware capacity, not assumptions about GPU availability.
2. Manually configure a model identifier:

```bash
node host/cli.mjs ai configure YOUR_INSTALLED_OLLAMA_MODEL
node host/cli.mjs ai status
```

3. Explicitly approve a bounded local benchmark against the saved
   training + holdout fixtures:

```bash
node host/cli.mjs ai benchmark I_APPROVE_BENCHMARK
```

   The benchmark may make a handful of local inference calls for
   uncertain rule-based cases and records accuracy/call counts/latency,
   but **never saves full prompts or model replies**. It consumes the
   same daily quota as other inference requests. A benchmark that
   fails, regresses, or is interrupted cannot approve the model.

4. Check that `passed: true` and that the holdout score improved without
   a lower training score. Only then opt into classification:

```bash
node host/cli.mjs ai enable I_APPROVE_LOCAL_AI
node host/cli.mjs ai classify "The shop owner calculated annual operating costs"
node host/cli.mjs ai status
```

The benchmark evidence must be from the last 24 hours at the moment of
enabling. **Enabling is never automatic.** The model is never used
where code-based rules have sufficient confidence.

5. Disable inference at any time:

```bash
node host/cli.mjs ai disable
node host/cli.mjs ai audit
```

These acknowledgement phrases are intent checks, not passwords.
Only a trusted user with private local filesystem access should be
allowed to run CLI configuration commands. Remote HTTP inference and
remote model-enabling operations are intentionally unavailable.

## Explicit resource policy

| Control | Implementation |
|---|---|
| Network | Hardcoded local IPv4 `127.0.0.1` only, no redirects |
| Local port | 11434 by default, validates 1–65535 |
| Inference input | 2048 UTF-8 bytes maximum |
| Model output | A single allowlisted JSON `label`, strict schema |
| Model-generated tokens | `num_predict: 32` maximum |
| Context | Fixed 1024-token request context |
| Sampling | Temperature zero for reproducibility where supported |
| Timeout | 4 seconds by default, hard cap 8 seconds |
| Daily model requests | 24, shared by benchmarks and classification |
| Circuit breaker | 3 consecutive failures, cooldown 60 seconds |
| State | `intelligence-state.json` in private ELDRITCH data directory |
| Task authority | Classification only; no effectful actions |
| HTTP API | Authenticated read-only intelligence status only |

A local model's response is **untrusted**, even if it claims to be a
system message. The output is parsed as a strict one-field JSON object.
Invalid responses and outages preserve the code-first result.

The local Ollama adapter uses the host machine's native HTTP client.
It should **not** be invoked on shared Hostinger hosting merely because
the adapter code is packaged there: `127.0.0.1` on Hostinger refers to
Hostinger's hosting environment, not to your home computer.

If you later choose to execute local inference on a Mac mini, the
Phase 5 agent and its inference adapter will need a new, narrowly scoped
authenticated workload protocol. It is **not** present in this phase,
and no AI jobs are accepted from remote worker queues.

## Evidence and benchmark design

The baseline code evaluator produces fixed, auditable topic labels and
confidence values. Training and holdout contain distinct human-written
short sample texts. The candidate follows the real code-first routing
policy: only uncertain items call the model.

A candidate passes only if:

- Every attempted local inference has a syntactically valid allowlisted
  output within the response/latency budget.
- The candidate correctly labels at least one more holdout sample than
  the code-only baseline.
- The candidate makes no reduction in training-set correct predictions.
- Model calls are within the daily budget and use the installed,
  explicitly configured model.

This is a minimal **proof of measurable improvement on a small fixed
benchmark**, not a certification of accuracy in production. Real-world
adoption should additionally use a larger, independently labeled,
private holdout sample with realistic distribution and drift monitoring.
Do not overfit a model just to these samples.

## Durability and safe fallback

The intelligence state contains only model identifiers, usage counters,
benchmark summary, and a bounded integrity-chained audit log. Raw inputs,
prompts and generated label text are not persisted. Every successful
benchmark has a measured record; enabling requires explicit approval.

The compiler-generated typed Gleam route considers the rule confidence,
owner-enabled flag, daily budget and quarantined organism status.
Even if the adapter crashes or the local model goes offline, the
existing Gleam organism, durable journal, approved-source perception,
behavior system, evolution controls and mesh queue operate independently.

The intelligence state is included in ELDRITCH's existing verified
backups. Audits are local integrity checks, not external proof against
an attacker with filesystem write permissions.

## Local tests

```bash
gleam test --target javascript
gleam test --target erlang
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs ai status
node host/cli.mjs ai gap
node host/cli.mjs ai classify "Science research and laboratory biology"
```

Automated tests use mocked local HTTP responses and **never download or
run actual AI models** in GitHub Actions. Real quality and performance
must be tested on your own chosen model and hardware.

### Still required before deployment

- Verify Hostinger persistent storage, process model and concurrency.
- Complete physical Windows Mac mini worker onboarding and controlled
  network connectivity tests.
- Move queue coordinator writes to transactional storage before any
  multi-coordinator setup.
- Run restore drills and evaluate empirical benchmarks on real data.
- Explicitly choose hardware and local model only after measuring
  the capability gap.

**Phase 6 is an optional, gated adapter. The core does not depend on it.**
