# Phase 24 — reproducible worker microbenchmarks and scarcity-aware scheduling

Phase 24 extends Phase 23's bounded, pull-based worker fairness. It adds **local, explicitly approved deterministic microbenchmarks** and an **optional scheduling heuristic** to make better use of owner-approved worker capabilities. No new worker capability, arbitrary program execution, remote shell, network scanning, untrusted model, daemon or multi-host consensus is introduced.

## Local performance benchmark

Use this on an ELDRITCH Node 20+ host. It runs **only the two existing allowlisted and deterministic workers' pure operations** in the local Node process, without creating mesh jobs, sending network requests or persisting results.

```sh
cd cores/gleam
node host/cli.mjs mesh benchmark RUN_LOCAL_DETERMINISTIC_WORK_BENCHMARK 12
```

The optional iteration count must be 2–32. Four untimed warm-ups precede each set. The benchmark executes and verifies `numeric_profile` on 64 samples and `text_analysis` on 2048 bytes. Results include minimum, median and p95 wall-clock microseconds, and a deterministic result hash. Results are local, load-sensitive observations, **not a normalized cross-machine ranking**; they never affect worker routing by themselves.

## Scarcity-aware work selection (opt-in)

The baseline Phase 21 FIFO and Phase 23 peer fairness remain unchanged unless an operator explicitly enables Phase 24:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh scheduler configure enable 8 5000 CONFIGURE_SCARCITY_AWARE_SCHEDULER
node host/cli.mjs ops resume RESUME_ELDRITCH
node host/cli.mjs mesh scheduler status
node host/cli.mjs mesh scheduler preview MY_WORKER_ID
```

The two parameters are **lookahead size** (2–16 eligible ready jobs) and **maximum FIFO bypass age** (0–30,000 ms). On an actual authenticated worker claim, the coordinator:

1. Returns an existing fenced lease first (unchanged lost-ack reconciliation).
2. Enforces the existing operator-configured task-type/payload caps, then the Phase 22 capacity gate.
3. Considers at most the next `scanLimit` eligible ready jobs. A job with **fewer other online, idle, compatible, nonpressured workers** can be preferred over the oldest FIFO job.
4. Enforces FIFO when the oldest eligible job reaches the `maxBypassMs` age limit, bounding starvation from newly arriving scarce jobs.
5. Applies existing Phase 23 fair-claim deferral and the regular single-host atomic lease fence before any worker receives the job.

Selection is still **pull-based and deterministic**. No job is reserved for a worker, and no proactive job moves occur. The optimization uses only approved capability eligibility and coordinator heartbeat state, not noisy microbenchmark scores. A disabled configuration retains prior FIFO semantics.

To disable safely:

```sh
node host/cli.mjs ops pause PAUSE_ELDRITCH
node host/cli.mjs mesh scheduler configure disable 8 0 CONFIGURE_SCARCITY_AWARE_SCHEDULER
node host/cli.mjs ops resume RESUME_ELDRITCH
```

Changes require paused mode and the explicit acknowledgement; configuration revision and digest are audit-anchored in the existing atomic ledger and checked on every load. Old workers and archived jobs are not migrated or rekeyed.

## Failure drills and limitations

Disposable tests exercise deterministic workload verification, bounded repetitions, owner approval, scarcer-job preference, old-job starvation prevention, unavailable/pressured peers, restart recovery of policies and lease identity, stale-completion fencing after simulated lease expiry, corrupted policy/audit detection, and CLI read-only inspection.

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase24-scarcity-scheduler.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

These are **local process/ledger simulations**, not real-world Mac/Windows benchmarking evidence, physical power-loss certification, measured throughput improvement or distributed coordinator fault tolerance. Pending work still requires an authorized worker to poll.

This work remains a stacked draft based on Phase 23. No merge or deployment is performed. Phase 16's **single 10,223-line JavaScript source** remains unchanged.
