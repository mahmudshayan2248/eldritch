# Phase 25 — GPU neural sphere and measured 3D wave-mesh charts

This is a **real code performance and presentation update**, stacked on the existing no-login Phase 25 branch. No changes to the ELDRITCH coordinator, identity, mesh journal, workers, credentials, emergency-stop semantics or the original 10,223-line Phase 16 module. No main merge or deployment.

## Graphs: curved surface profiles from actual readings

All the original six mini-bar chart slots, five navigation thumbnails and two left/right mini-canvases now use the same light **cyan / magenta / violet perspective wave-mesh renderer** inspired by your image. It uses the original `currentMetrics()` real backend values (mesh pending/leased/done/dead/cancelled; actual worker distribution claims; capacity/routing status; latest benchmark results). No demo series, random heights, invented time history or synthetic workload counts.

The 3D-like depth effect is a **projection of the same underlying real values across several translucent contours**, not additional measured series. This is a **category profile**, never labeled as historical trends. Empty/unavailable records show `NO RECORDED DATA`; an all-zero measured series shows `ALL MEASURED VALUES: 0`. Benchmark graphics appear only if the benchmark actually ran.

Wave charts redraw **on actual telemetry changes or resizing**, not on an animation timer. A data-signature cache prevents unnecessary path construction and repeated drawing for identical data. Each chart uses a small 1× 2D canvas, no costly drop shadows or external libraries.

## Sphere: real GPU acceleration when available

The main perfectly circular procedural sphere retains its 1,900 source points, 30 great-circle filaments, linked network, neon palette, live worker/event/job/workflow highlights, operator drag/zoom, five visuals, and AUTO/ECO/HIGH modes.

New WebGL 1 code (supported in many Mac/Chrome configurations) uploads point, link, filament and orbit buffers *once*, then rotates and draws them on the GPU through a small number of draw calls. Actual record markers are uploaded separately only when backend data refreshes. WebGL shaders use orthographic projection so the sphere stays perfectly round.

When the GPU context cannot initialize or is lost, the original adaptive Canvas2D renderer remains available. The GPU renderer uses the same existing full-screen source canvas for pointer interaction; the added WebGL canvas cannot intercept mouse input.

This is **not a claim of a measured FPS increase** on the user's 2016 Intel MacBook. GPU availability and browser acceleration can vary by platform, graphics driver and browser settings. Use the in-dashboard quality selector: AUTO, ECO (lower frame target) or HIGH.

## Install and test

1. Stop the existing localhost ELDRITCH process with Ctrl+C (do not run two coordinators against the same state).
2. Fetch branch `assistant/phase25-gpu-neural-wave-charts` into a **new** worktree or clone.
3. Run the same launcher: `bash cores/gleam/scripts/run-local-console.sh` inside that checkout.
4. Open `http://127.0.0.1:8777/`. The existing no-login, HttpOnly localhost session system still works.
5. The sphere performance selector now shows **GPU** next to FPS when hardware rendering is active. Otherwise the original 2D fallback remains in place.
6. Inspect each mini-graph and ensure real counters are displayed, or honest empty states when no entries exist.

No OS reinstallation, permissions changes, browsing outside localhost, Hostinger deployment, data migration, or state reset is required. The runner uses the existing default `~/.eldritch-phase25-console` data directory unless `ELDRITCH_NATIVE_DATA` was deliberately overridden.

## Checks

```bash
cd cores/gleam
node --test host/phase25-gpu-wavemesh.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

Automated tests verify script syntax, controls, wave geometry derivation from observed values, empty-data behavior, WebGL GPU path and Canvas fallback code. They do **not** benchmark physical GPU frame times without running in a real browser.
