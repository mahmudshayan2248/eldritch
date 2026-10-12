# Phase 3 — Behavior engine (prototype)

Implemented in the Node host adapter, with deterministic declarative rules. This phase does **not** add arbitrary script execution, shell access, outbound mutations, or AI.

## Commands

From `cores/gleam` after `gleam build --target javascript`:

```bash
node host/cli.mjs behavior install examples/behavior-rules.json
node host/cli.mjs behavior rules
node host/cli.mjs record discovery 1
node host/cli.mjs behavior plan
node host/cli.mjs behavior tasks
node host/cli.mjs behavior execute 20
node host/cli.mjs behavior approve TASK_KEY
node host/cli.mjs behavior execute 20
```

`node host/cli.mjs cycle` now also plans and executes eligible local tasks after perception. Rules are **opt-in**; none are installed automatically.

## Rules

Each rule contains a unique ID, event trigger (discovery, alarm or heartbeat), one of three local-only actions (observe, review, summarize), integer priority (0–100), integer cost (1–20), explicit dependencies by rule ID, and a boolean approval gate.

Events produce stable SHA-256 task keys, preventing duplicate task creation after restart. A dependency maps to a task triggered by the **same event**. Cycle detection rejects circular rule graphs. Scheduling is bounded to 256 tasks, with a maximum of 32 rules. Selection honors priority, cost budget, dependencies and explicit approvals.

Actions currently create structured local results in a durable task ledger. **They do not yet fetch additional sources, synthesize text, or perform external actions.** This is a safe foundation for real workflows rather than a claim of completed complex autonomy.

## Known limits / next hardening

- Single-node filesystem locking only; not a distributed lease system.
- Ledger is bounded and has no archival/compaction yet.
- An unexpected process crash during a write may require restore; the task ledger uses atomic file replacement.
- Approval is a local CLI operation. It is not yet a separate authenticated role-based approval workflow.
- Rules and task ledgers are included in backups, but this prototype has no independent tamper-evident task audit journal.
- The behavior planner currently lives in Node; future work can migrate pure rules into Gleam to preserve a fully typed decision core.
- Do not enable externally consequential actions until durable authorization, audit and recovery controls are implemented.
