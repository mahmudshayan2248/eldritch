# Phase 25 — Real-data neural bridges around ELDRITCH

**Delivered:** The 1,900-point central sphere, internal motion, circular outline, no-center-text redesign, real runtime UI, and the existing operational controls are preserved. Only the **external** neural structure has been redesigned.

The reference-inspired exterior is now a significantly larger **neural connection canopy**. Three families of 30 procedurally shaped guide fibers fan from scattered outer points toward the sphere's actual geometric surface, in **jade green, golden amber and coral orange** instead of the previous cyan/magenta external ribbon palette. Guide fibers are labeled decorative, not physical topology.

### Live records drive the network

The browser builds additional actual-signal filaments using only authenticated ledger records already loaded by ELDRITCH's local control-plane interface: workers, queued jobs, recent events, workflows, and provenance memory (fetched with the existing on-demand module API).

Each actual record becomes **one distinct external neural fiber** terminating on a corresponding fixed point of the sphere. Up to 160 record-fibers render per update, with source colors by record type. The exterior canopy forms a genuine-record point cloud, with several visible light samples per fiber — these are **not** counted as extra events/jobs/workers.

The outer structure changes its network geometry as real records are added or removed. Its animation speed and deformation strength depend on the number of genuine records in the current snapshot, calculated only from loaded records. No fictitious metrics, fabricated worker nodes, invented history or demo data are used.

### Performance & safety

- WebGL GPU path: upload geometry only after real record changes / 12-second coordinator polling; vertex shaders morph the external paths smoothly per frame using just uniforms. Original sphere colors and shaders remain intact.
- Canvas2D fallback: draw a bounded subset of real-record paths with the new palette, adaptively capped for older Intel Macs.
- Reduced motion and hidden-tab behavior are unchanged. Original 14 measured wireframe charts, emergency stop, audit, data persistence and no-login localhost-only access remain intact.
- The sphere's center is deliberately **empty**; the previously removed logo/counters/text are not restored.

### Run on Mac

Stop the old ELDRITCH server with Ctrl+C before starting this branch (do not run two coordinators on the same data directory).

Checkout **assistant/phase25-data-neural-bridge** to a separate worktree and run the existing `cores/gleam/scripts/run-local-console.sh` launcher. The UI opens at `http://127.0.0.1:8777/`. Your original ledger is preserved by the launcher.

Tests: `node --test host/phase25-data-neural-bridge.test.mjs`, `node --test host/*.test.mjs`, and the existing Gleam JavaScript/Erlang CI. WebGL appearance and physical FPS must still be inspected in your browser; CI does not simulate the GPU hardware.
