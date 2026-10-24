# ELDRITCH — anchored neural ribbons and large measured wave-mesh HUD

This is a complete **source-code modification**, stacked on the GPU-enabled, no-login Phase 25 branch. The changes remain isolated to the browser UI and its tests; the persistent identity, worker mesh, memory, operations, authentication, emergency interlock and Phase 16 source are not touched.

## Exact appearance

- Keep the **existing spherical neural core in the center** at the same normalized position. Default animation is stationary and renders **on demand only**: initial page load, actual data refresh, drag, pinch/wheel, size change, quality/mode change, or tab activation.
- The sphere remains a mathematical sphere: 1,900 source points and 30 great circles. Dragging/zooming still work when requested.
- Surround the sphere with three interwoven **cyan, violet and magenta particle-ribbon families**, 30 detailed strands (three families times ten), with many luminous particles. Geometry is precomputed once and uploaded to WebGL GPU buffers; the sparse Canvas2D fallback is retained.
- Draw the decorative braids only as clearly labeled **procedural geometry**; they do not misrepresent physical workers or data connections. Real worker/job/workflow/event highlights are still sourced from real records.
- Constrain the three-column dashboard to a **1,510 px centered width**, reducing the gaps between the central sphere and side instrumentation. Keep all sections and original dark/HUD visual language.
- Increase body type to 16 px, major figures to 37 px, main headers to 14 px, panel metrics to 14.5 px, and the central ELDRITCH label to 24 px, with responsive adjustments for narrow screens.

## More real, larger 3D wireframe graphs

Fourteen data-backed neon wave-mesh charts now fill the left, right and lower panels, each typically **126 px high**: identity, mesh, workers, jobs, workflows, recovery, events, health, routing, capacity, distribution, scheduler, benchmarks and memory.

They use only already-present backend readings, including the measured event kinds, recorded worker claims, memory stats, workflow states, worker health, queue counters and actual benchmark results (only when run). The cyan/magenta layered wireframe is a **2.5D perspective depiction of category values**, not additional measured data or a historical time series. Unknown/missing values display `NO RECORDED DATA`; real all-zero values display `ALL MEASURED VALUES: 0`. There is no mock/demo/random telemetry.

## Performance

- **No perpetual animation loop**: the main sphere remains still until interaction or updated data. This removes idle GPU/CPU frame load, important for older Intel Macs.
- WebGL uploads ribbons/filaments/points once and uses a few batch draw calls for each requested repaint. Canvas2D fallback renders ribbon contours sparsely.
- Small charts only redraw when their measured data signature or dimensions change; no animation timers. Quality control retains AUTO/ECO/HIGH.
- No new packages, libraries, web requests, persistent caches, secrets, permissions or external domains.

## Local test

Stop the **previous** ELDRITCH server first (Ctrl+C). Running two coordinators with the same data folder risks concurrent ledger access.

Fetch branch `assistant/phase25-anchored-ribbon-telemetry-hud` to a new worktree or checkout and run the original launcher:

```sh
bash cores/gleam/scripts/run-local-console.sh
```

Open http://127.0.0.1:8777/. No login is required. If you used a custom `ELDRITCH_NATIVE_DATA` before, retain it; otherwise the launcher uses the same isolated default `~/.eldritch-phase25-console` data and preserves your local records. Hard refresh using Cmd+Shift+R if necessary.

```sh
cd cores/gleam
node --test host/phase25-anchored-ribbon-hud.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

These tests validate geometry, JS parseability, live chart presence and preservation of original routes/buttons. GitHub CI does not measure actual frame timings on your physical Mac.

No merge to main, deployment to Hostinger, macOS reinstall or destructive local change is performed.
