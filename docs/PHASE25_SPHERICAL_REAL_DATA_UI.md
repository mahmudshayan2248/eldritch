# ELDRITCH Phase 25 — precise sphere, readable telemetry, zero invented charts

This is a **non-destructive UI-only refinement** stacked on top of `assistant/phase25-neural-ui-performance`. The same dark Jarvis-style dashboard, existing operator actions, real 28-module backend, authenticated local API, colors, navigation, adaptive canvas rendering, Phase 16 source and persisted state are preserved.

## Sphere fixed

Previously 24 filament paths used an almost constant horizontal radius while changing their vertical location. The result looked cylindrical. Now 30 different great-circle filament paths use orthogonal basis vectors and a common **unit sphere radius**, for which `x² + y² + z² = 1` everywhere. Orthographic rotation and a single shared X/Y scale ensure an **exact circular silhouette** at every frame and every rotation. There is no latitudinal cylinder approximation or per-view deformation.

The source contains the original **1,900 geometric points**, six neon palettes, rotation/drag/zoom, five visual modes and ECO/AUTO/HIGH drawing-density settings. Performance batching and adaptive rendering remain intact.

**Reality distinction:** The geometric sphere is an artistic network shell — there are not 1,900 actual workers when your runtime shows zero. High-contrast green, pink, cyan and amber overlaid points are generated only for **existing authenticated workers, queued jobs, journal events and staged workflows**. The on-screen counter tells you how many highlighted points actually represent stored records. No synthetic task, worker, event, AI throughput or benchmark record is created.

## All graphs are factual

The prior hardcoded sinusoidal charts, decorative waveforms, fake 40-bar activity patterns and mini-swarm counters have been replaced with readings from the real authenticated overview API:

- Mesh / task graphs: real persisted pending, leased, completed, dead and cancelled queue counts.
- Recovery: real leased/dead/cancelled counts; it is **not** a fabricated historical recovery trend.
- Distribution: actual worker `claimsSincePhase23` counts. No workers means `NO ACTUAL WORKER CLAIM COUNTS`.
- Scheduler: real `readyQueue` capacity/routability counters.
- Benchmark: **no graph until the user actually runs the existing deterministic local benchmark**. The previous synthetic zigzag illustration has been removed.
- Five small view thumbnails and two side mini-canvases render selected actual worker, queue, identity, capacity, routing and health counts. They no longer animate synthetic signals.

No historical timeseries are invented. Unknown metrics display `—` / `NO DATA`, and genuine measured zeros appear as `ALL MEASURED VALUES: 0`. One count equals one real logged event, not an imaginary quantity. Worker reports are still authenticated self-reports, not hardware attestation.

## Legibility

The 9–10 px panel labels, cramped metrics and 17 px central title have been scaled up: body 14px, HUD headers 12px, metrics 12.5px, core title 22px, tooltips and module inspector enlarged. Side rails are wider on desktop; responsive smaller-screen layout and scrolling remain.

## How to test safely

**First stop your existing ELDRITCH server** with Ctrl+C. Never run two coordinators against the same data directory.

Fetch branch `assistant/phase25-spherical-real-data-ui` into a separate checkout/worktree. The existing launcher, `cores/gleam/scripts/run-local-console.sh`, starts the local UI and prints its token; the default `$HOME/.eldritch-phase25-console` data directory and all stored identity/jobs remain unchanged. If your previous launcher used a custom `ELDRITCH_NATIVE_DATA`, export that same path before starting. No initialization overwrite, system reinstall, migration, Hostinger deployment or `main` merge is performed.

Open `http://127.0.0.1:8777/` and authenticate with the token from Terminal. On Chrome, use Cmd+Shift+R to bypass an existing copy of the page.

## Checks

```sh
cd cores/gleam
node --test host/phase25-console.test.mjs host/phase25-console-performance.test.mjs host/phase25-spherical-real-data.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

The new geometry test checks all **2,910 spherical filament coordinates** within floating-point tolerance, including 360-degree closure, and projects circular silhouettes at multiple camera rotations. It also tests JS syntax, active controls, original five visualization modes, live-chart slots, preservation of real-data bindings and absence of old fake graphs.

CI validates functional invariants, not real FPS on the owner's Mac. Visual/browser rendering should be inspected on the local machine.
