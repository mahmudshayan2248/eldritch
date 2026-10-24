# Phase 25 — Obsidian Control redesign

A **complete, source-level replacement of the surrounding ELDRITCH user interface**. The central neural sphere, animated procedural ribbons, GPU/Canvas2D shaders, and actual runtime data integration are retained.

## Visual changes

The previous symmetrical wall of small neon panels is replaced by a quiet, cinematic command environment:

- New **Obsidian** masthead, entity-location breadcrumbs, local-session status and readable status chips
- First-class operator command toolbar with unchanged real tick, enqueue, worker, cycle, pause, resume and emergency controls
- Main **Core Observatory**: existing original neural sphere section, flanked by just four contextual health/identity/mesh/capacity panels
- Relocated five visualization presets **beneath** the core instead of competing for space above it
- Separate **Signal & Systems** observability deck with 12 large, interactive live module cards and original 14 wireframe charts
- 16px-equivalent comfortable sans-serif visual hierarchy, rounded matte slate surfaces, subtle aqua/coral highlights and restrained contrast
- Responsiveness for wide desktop, standard laptop, tablet and mobile; preserve reduced-motion behavior

The entire prior CSS layout and card language is replaced, **not** appended on top of the old multi-rail layout. The four stage cards and 12 telemetry-deck cards are the **same original markup** with the same IDs and events; only their placement and styling change.

## Preserved systems

- The **exact original** `<section class="orb-shell">` markup, with its canvas, labels, controls, performance toggle and internal real record markers
- Every JavaScript GPU shader, animated 1,900-point sphere, 30 spherical filaments and 30 external braided ribbons; no alterations to animation time or physics
- Actual worker jobs, identity, health, routing, capacity, distribution, scheduler, memory and recovery data bindings, real wave-mesh charts and on-demand inspectors
- Existing no-login local-only cookie session and original API/token isolation
- Existing safety interlocks, emergency stop, benchmarking, and strict operation allowlists
- No invented data, generated worker identities, synthetic throughput, network discovery, model behavior, database edits or new dependencies

## Test the redesigned UI

**Stop the running ELDRITCH server first** (Ctrl+C) to prevent two coordinators using the same data directory.

Fetch branch `assistant/phase25-obsidian-control-redesign` into a separate worktree or clone, and run `bash cores/gleam/scripts/run-local-console.sh` from that checkout. The localhost address remains **http://127.0.0.1:8777/**. The default existing data directory, `~/.eldritch-phase25-console`, is retained unless you had set `ELDRITCH_NATIVE_DATA` explicitly.

```bash
cd cores/gleam
node --test host/phase25-obsidian-redesign.test.mjs
node --test host/*.test.mjs
gleam build --target javascript
gleam test --target javascript
gleam test --target erlang
```

The specific integration tests assert each existing panel, chart, core controls, interactive view modes, safety actions and actual telemetry interfaces survive exactly once. Automated checks cannot replace a physical browser visual inspection or Mac-specific FPS measurement.

This is a stacked **draft** branch based on Phase 25 animated motion, not merged or deployed to `main`.
