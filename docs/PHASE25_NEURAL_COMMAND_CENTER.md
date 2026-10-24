# Phase 25 — ELDRITCH Neural Command Center

A real, dependency-free localhost web interface built on the Phase 24 Node host. This is not a generated concept image.

## Run on Mac (Node 20+, Gleam)

Checkout the Phase 25 branch and run:

~~~bash
cd cores/gleam
gleam build --target javascript
export ELDRITCH_NATIVE_DATA="$HOME/Desktop/eldritch-phase25-data"
export ELDRITCH_NATIVE_HOST=127.0.0.1
export ELDRITCH_NATIVE_PORT=8777
export ELDRITCH_NATIVE_TOKEN="$(openssl rand -hex 32)"
node host/cli.mjs init
node host/cli.mjs serve
~~~

Open http://127.0.0.1:8777/ and enter the exact token used to start the server (view with: echo "$ELDRITCH_NATIVE_TOKEN" in the same terminal). Keep it private. The page keeps that credential in memory only; reauthenticate after refresh. Stop the server with Ctrl+C. No Hostinger deployment is performed.

## Real data versus decorative neural field

The fullscreen 1,900-point rotating neural sphere (750 on reduced-motion devices), orbit filaments, particles, and miniature graphs are visually simulated — not machine topology, AI consciousness, real benchmark output or physical connections.

All operational numbers and records are taken from a bearer-authenticated, read-only API at /api/v1/console/snapshot. The backend connects to the real Phase 1–24 modules: identity, heartbeat journal, health, doctor, safety interlock, workers, jobs, DAG plans, durable workflows, checkpoint/recovery, audit/archives, memory records, source registry, event delivery/subscriptions, evolution laboratory, intelligence status, telemetry, worker routing, capacity, distribution, and scheduler policy. Any subsystem that cannot load is explicitly marked unavailable with a bounded error instead of inventing a value.

Click HUD panels to inspect source JSON, use the memory inspector to search actual memory records, or select one of five decorative visualization modes. Updates poll every 6.5 seconds without reloading.

## Local operator actions

The interface supports bounded heartbeat tick, approved numeric/text job enqueue, one local work-step for a previously provisioned worker, one confirmed observation cycle, operator pause, explicit resume, exact-string-confirmed emergency stop, and deterministic local benchmark.

Local actions require an authenticated administrator bearer and use the original coordinator's fencing, interlock and work-validation checks. Unknown commands and extra keys fail closed. No new worker credential, remote shell, arbitrary code execution, persistent chat AI, machine discovery, or unattended scheduler exists.

Only the local static UI is unauthenticated, and it contains no state or credentials. State reads and actions require bearer authorization. The console is locally bound and protected by CSP, no-store headers and clickjacking protection, with no external CSS, JavaScript or CDN. The bearer token is never stored in browser localStorage or cookies.

Advanced Phase 17–24 policy configuration remains available through the original protected operator CLI; those modules are inspectable rather than editable through this first dashboard iteration.

## Regression tests

~~~bash
cd cores/gleam
gleam build --target javascript
node --test host/phase25-console.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
~~~

The dedicated integration test starts the actual HTTP server on an ephemeral loopback port, checks JavaScript syntax, missing-data handling, bearer enforcement, bounded enqueue/completion and stop-state rejection. The results do not constitute physical multi-host validation.

This branch remains a stacked draft off Phase 24. The Phase 16 original 10,223-line consolidated module is unchanged, and no code is merged or deployed.
