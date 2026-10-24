# Phase 25 — Neural command center performance hotfix

**Purpose:** Retain the exact existing immersive HUD, operator controls, 28 real back-end module inspectors, 1,900-point source sphere, five modes, colors, background filaments, memory inspector and existing safety protections while making older Intel Mac hardware responsive.

## Changes

### GPU/Canvas draw work

- The 1,900 source points remain intact in a typed array. Their 3D projections are written into reused Float32Arrays rather than allocating new objects on every frame.
- Over 1,800 per-line `stroke()` calls are now grouped into six colored paths. Hundreds of particle `fill()` calls are grouped into six colored batches. Dynamic per-particle shadow filters are replaced by a few glowing accent batches.
- Luminous orbital curves precompute their trigonometry once, then rotate lightweight coordinates. No longer computes tens of thousands of trigonometric operations each second.
- Canvas draw pixel ratio is bounded to 1 in AUTO and ECO; HIGH allows up to 1.25. AUTO reduces draw density and the frame target when render time is consistently high. The complete source sphere remains in memory.
- Main view targets **24 FPS** in AUTO, **18 FPS** under sustained load, **12 FPS** in ECO/reduced motion, and up to **30 FPS** in explicitly selected HIGH. Actual FPS depends on the device; the small badge reports recent observed FPS and displayed point count.
- Five thumbnail canvases are static; the two mini decorations redraw only about once per 1.3 seconds. Browser `visibilitychange` and `IntersectionObserver` suspend the central render when the tab or sphere is not visible.
- `ResizeObserver` caches canvas sizes and only reallocates backing buffers after a real size change. No `getBoundingClientRect` on each frame.

### Real backend polling

- The original unscoped `/api/v1/console/snapshot` still returns all 28 modules for backward compatibility.
- The browser now polls a 16-module *real* overview every 12 seconds, rather than reading all modules every 6.5 seconds. The missing 12 are **not removed**: clicking any panel or selecting a module from MODULE ATLAS makes an authenticated, allowlisted on-demand request to `/api/v1/console/module?name=...`.
- Open module views update on demand; their cached data is preserved across overview refreshes.
- The existing bearer token requirement, Node control-plane actions, job/worker lease semantics, emergency stop and `ELDRITCH_NATIVE_DATA` are unchanged.

## Run locally, safely

1. Stop your **existing** Phase 25 server with Ctrl+C before starting the optimized server. This avoids two coordinators using the same persistent data directory at once.
2. Fetch the `assistant/phase25-neural-ui-performance` branch into a **new worktree** rather than overwriting your current Phase 25 source.
3. Run `bash cores/gleam/scripts/run-local-console.sh` from the optimized checkout; it uses the **same existing isolated Phase 25 data directory** by default, but only after the earlier server is stopped.
4. Open `http://127.0.0.1:8777/`. Authenticate using the token printed in Terminal.
5. Use the subtle `AUTO · FPS · PT` control at the bottom-right of the sphere to cycle between AUTO, ECO, and HIGH. Try **ECO** if AUTO remains slow on an older Mac.
6. Use MODULE ATLAS to inspect modules that are loaded on demand; all 28 remain accessible.

No GitHub `main` merge, Mac OS reinstall, Hostinger deployment, database migration, reinitialization of existing data, or destructive command is performed.

## Verification

```bash
cd cores/gleam
node --test host/phase25-console.test.mjs host/phase25-console-performance.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

CI verifies functional parity and JavaScript syntax, not real FPS on the user's machine. No speedup percentage or measured Mac performance is claimed.
