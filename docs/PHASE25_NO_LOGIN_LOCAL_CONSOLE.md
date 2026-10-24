# Phase 25 — No-login localhost command center

The Phase 25 dashboard now opens directly at **http://127.0.0.1:8777/** with the entire existing HUD, precise neural sphere, live runtime telemetry, Module Atlas, benchmarks, workflows, control actions and emergency stop. **There is no sign-in overlay, credential input or manual token copying.** All existing persistent ELDRITCH data and GitHub branches remain unchanged.

## Authentication design

Removing a form does not mean exposing worker or administrator API credentials.

- The static dashboard is served ONLY on a locally bound ELDRITCH coordinator. Only exact loopback Host headers (127.0.0.1, localhost or ::1 with the actual listening port) are accepted. Requests with mismatched Host headers fail closed.
- Each process start creates a new random **256-bit browser session**. GET / or GET /console silently issues this credential as an **HttpOnly, SameSite=Strict, Path=/** cookie without inserting any bearer token into the source HTML or JavaScript. It is never written to the data ledger.
- A valid cookie gives access only to the existing allowlisted **/api/v1/console/** endpoints (overview, module detail, local operator actions and bounded memory search).
- Mutating browser requests must additionally have an **exact matching Origin header**. If present, Sec-Fetch-Site must be same-origin. Cross-origin posts and missing-origin cookie posts fail with 403.
- The original strong admin bearer still gates the other **/api/v1/** routes; the original worker bearer still exclusively authenticates worker ID–scoped routes. No worker credential can be minted, read, or used for dashboard authorization.
- The session dies with the server process. Loading the page again after restart transparently creates a fresh cookie.

**Security trade-off:** Anybody who can browse the machine's localhost endpoint can use this no-password dashboard (including the emergency-stop controls). Do not expose this port via tunnels, reverse proxies, forwarded ports, containers, remote desktops or untrusted browser extensions. A no-login UI intentionally does **not** provide user account authentication.

## Run

**Stop the previously running ELDRITCH server with Ctrl+C before starting this one.** Do not run two coordinators using the same data directory.

Use `assistant/phase25-frictionless-local-console` from a new separate worktree. Then run:

```sh
bash ~/Desktop/eldritch-phase25-no-login/cores/gleam/scripts/run-local-console.sh
```

The launcher builds and starts the existing local runtime at http://127.0.0.1:8777/, automatically opens a browser tab, and no longer prints an administrator token in your terminal. It keeps the existing default local data directory, `$HOME/.eldritch-phase25-console`, unless you already set `ELDRITCH_NATIVE_DATA` to a custom path.

Reload the browser using Cmd+Shift+R once if the old form is still cached.

## Test

```sh
cd cores/gleam
gleam build --target javascript
node --test host/phase25-local-console-session.test.mjs host/phase25-console.test.mjs
node --test host/*.test.mjs
gleam test --target javascript
gleam test --target erlang
```

The new tests verify no UI credential fields, actual automatic cookie creation, cookie privacy attributes, localhost Host checks, cross-origin action rejection, real UI state and jobs, and continued separation of worker versus administrator authentication.

No deployment, main-branch merge, migration or OS reinstallation is performed.
