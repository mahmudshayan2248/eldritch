# Phase 25 — subtle neural drift and morphing orbital ribbons

ELDRITCH's existing visual command center now animates the **interior neuronal point field and its connecting lines** as well as the three colored **decorative ribbon families outside the sphere**, without rotating, translating, or distorting the spherical core's outline.

## What moves

- All 1,900 procedural neural points drift in three dimensions along the mathematically unit-length spherical surface. Their links use the *same* position function, preventing disconnected lines or slipping marker locations.
- The 30 precomputed braids surrounding the sphere gently breathe, twist and ripple within a small bounded radius (low-speed, low-amplitude cyan/purple/pink visual motion). Ribbon particles follow the same deformation as the ribbon filaments.
- Actual worker, job, workflow and event markers continue to be placed from real runtime records. They follow their underlying point position exactly; changing the decoration never creates a synthetic record or alters a live counter.
- The central core and silhouette stay in the exact same screen position; only internal point positions and external ribbon contours change. User-driven mouse drag, zoom and five visualization modes remain.

## Performance and accessibility

- When hardware WebGL is available, preexisting point/link/ribbon buffers are uploaded *once*. Only two additional scalar shader uniforms (time and visual family) change between batched draw calls. No CPU rebuild or per-frame buffer upload.
- WebGL frame budget: AUTO up to 28 FPS, ECO up to 14 FPS, HIGH up to 40 FPS. Canvas2D fallback performs matching normalized motion at capped rates of 13/8/19 FPS (or 10 FPS in AUTO under sustained load). These are **targets**, not guaranteed physical measured frame rates on the MacBook.
- GPU driver/context loss falls back to the existing CPU Canvas renderer. Hidden browser tabs or off-screen spheres stop animating. When the OS has **Reduce Motion** enabled, only event-driven redraws occur, not continuous animation.
- Wave-mesh charts continue to render *only on real data changes*, not every animation frame. Live operational values, authentication, memory, worker distribution, recovery, commands, emergency-stop logic and persistence are untouched.

## Local run

Stop any prior ELDRITCH localhost server using Ctrl+C before starting this branch; never run two coordinators against the same data directory.

Use the stacked feature branch `assistant/phase25-animated-neural-motion`. Run the existing `cores/gleam/scripts/run-local-console.sh` launcher in that checkout, then open `http://127.0.0.1:8777/`. The default ledger remains `~/.eldritch-phase25-console`, unless the prior launcher used a custom `ELDRITCH_NATIVE_DATA`. No login form is introduced, and no migration is needed.

If animations are too intense, select **ECO** in the sphere performance control. The normal UI still allows drag/zoom; Reduce Motion at the OS level suppresses continuous animation.

## Testing

```sh
cd cores/gleam
node --test host/phase25-neural-motion.test.mjs host/phase25-anchored-ribbon-hud.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

Regression checks cover shader phase/deformation, exact sphere normalization in the fallback, real markers following moving points, no idle unbounded CPU work, hidden-tab and accessibility conditions, no fabricated telemetry and preservation of original controls. GitHub CI does not measure hardware frame rate; local testing is necessary to assess visual smoothness on a specific machine.

No merge to main or production deployment is made.
