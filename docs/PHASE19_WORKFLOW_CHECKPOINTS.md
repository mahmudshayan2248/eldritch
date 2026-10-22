# ELDRITCH Phase 19 — Bounded workflow policy, durable checkpoints and restart analysis

Phase 19 builds on Phase 18's **owner-approved deterministic numeric/text workflows** and the existing fenced single-coordinator mesh. No background scheduler, unattended action, general code execution, external network access, local AI inference, or multi-host consensus is introduced.

## Workflow policy — opt-in and paused-only

A workflow can be configured with a **total dispatched-job cap** (1–16) and a minimum interval between operator-invoked dispatch batches (0–3,600,000 ms). If no Phase 19 policy is configured, the preexisting Phase 18 limits remain in force: at most 16 nodes and 4 per operator step.

To configure a workflow, first pause ELDRITCH using its normal safety command:

```sh
cd cores/gleam
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh workflow policy analysis-2026 8 60000 CONFIGURE_VERIFIED_WORKFLOW_POLICY
node host/cli.mjs ops resume RESUME_ELDRITCH
```

Policy changes occur under the existing exclusive ledger lock. They cannot lower a cap beneath already dispatched jobs, reset the previously recorded dispatch timestamp, or bypass a paused/emergency interlock. Dispatch enforces both total cap and cooldown **inside the same atomic ledger mutation** that creates jobs and audit records. Read-only continuation displays `policy-cooldown` and `policy-total-budget-exhausted` without submitting more work.

The acknowledgement strings are checks of explicit operator intent, **not authentication credentials**. Do not expose an administrative CLI or writable data directory to untrusted users.

## Persistent, tamper-evident checkpoints

A checkpoint is a small aggregate **evidence record**, not a second copy of worker receipts or an executable snapshot. It contains the workflow's immutable digest, progress counters, prior-hash, and a SHA-256 digest of each node's observed job ID, state, fence and verified completion hash.

```sh
node host/cli.mjs mesh workflow checkpoint analysis-2026 CHECKPOINT_VERIFIED_WORKFLOW
node host/cli.mjs mesh workflow history analysis-2026
node host/cli.mjs mesh workflow continuation analysis-2026
```

Checkpointing is explicitly operator-triggered, including while paused/emergency-stopped, and never claims jobs or resumes the interlock. The coordinator validates completed deterministic results before recording evidence. All checkpoints and corresponding audit anchors commit **together with the existing `mesh-state.json` ledger**, so a crash before an atomic rename preserves the old state and a crash after rename preserves the full new state.

At most **64 checkpoints across all workflows** may be recorded. Entries are globally monotonically timestamped and hash-chained; each entry is linked to a `phase19-workflow-checkpoint` event in the active or archived mesh audit. Capacity exhaustion fails closed rather than pruning evidence. These local checks do not protect against a privileged actor able to rewrite the entire ledger and audit.

## Restart / continuation

`mesh workflow continuation ID` performs **read-only replay of the authoritative ledger**, validates the checkpoint chain, checks bounded policy, and returns the next approved operator action (`operator-step`, `await-worker`, `operator-review`, `complete`, or a policy block). No recovery action is automatically executed and no historical checkpoint is used to overwrite a newer ledger. Existing claims, receipt fencing, dead-letter, retry/backoff and idempotency semantics remain authoritative.

The tests include two disposable child-process `SIGKILL` crash points (before and after atomic mesh-ledger rename), durable cooldown/cap across restarts, forged completion rejection, audit/receipt tampering and emergency-stop checkpoint behavior. This is **process-crash simulation**, not physical power-loss testing, machine failover or fault-tolerant distributed consensus.

## Verification

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase18-result-workflow.test.mjs host/phase19-workflow-checkpoints.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

Phase 16's existing **single 10,223-line JavaScript file** remains unchanged. This PR is a stacked **draft**; no code is deployed or merged into `main`.
