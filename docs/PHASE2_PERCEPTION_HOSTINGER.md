# ELDRITCH Phase 2 — Perception, federated memory and scheduled hosting

**Status:** Implemented and tested in `feature/gleam-beam-core`; Hostinger
deployment not yet performed. The core remains written in Gleam. Node is an
I/O adapter; it does not decide how observations are classified.

## What it does

A registered and explicitly enabled HTTPS JSON feed or GitHub Releases
endpoint is sampled periodically. The adapter caps response sizes and items,
pins a DNS-validated public IPv4 destination, checks TLS, and rejects
redirects. New entries are canonicalized, hashed and preserved as immutable
source-attributed memory records. Gleam's observatory classifies a changed
fingerprint and schedules a replayable `discovery` event.

ELDRITCH does not browse arbitrary URLs, automatically follow links, crawl
private systems, or execute scripts found online. RSS/XML and full web
crawling are **not** implemented in the Gleam-native branch yet.

## Local quick start

From `cores/gleam/` with Gleam installed:

```bash
gleam test --target javascript
gleam build --target javascript
node --test host/*.test.mjs
node host/cli.mjs status

node host/cli.mjs sources add "Gleam releases" \
  https://api.github.com/repos/gleam-lang/gleam/releases github-releases 15
node host/cli.mjs sources list
node host/cli.mjs sources enable SOURCE_ID_FROM_PREVIOUS_OUTPUT
node host/cli.mjs cycle
node host/cli.mjs memory stats
node host/cli.mjs memory list
node host/cli.mjs memory find Gleam
node host/cli.mjs events
```

Always inspect and approve the source before enabling it. Source registration
never enables network access by itself. Default minimum interval: 5 minutes,
recommended interval: 15 minutes. The cycle handles at most 2 sources and
at most 25 items per source, with an 8-second request timeout and 256 KiB
response cap. Failed feeds record an error and wait until their next due time.

## Local continuous operation

```bash
node host/cli.mjs run
```

The process evaluates a bounded cycle every five seconds, but each source
is independently rate limited. Press Ctrl+C to stop. Restarting resumes
previous identity, event history, enabled sources and observation files.

For shared hosting, use the **single-cycle command** instead:

```bash
node host/cli.mjs cycle
```

It does its work and exits; no daemon or background process is required.
The heartbeat schedule remains symbolic; energy recovery is now logged as
a `recover` event before simulated energy runs out.

## Persistent memory and offline replication

Data lives in `ELDRITCH_NATIVE_DATA` (default `.eldritch-native/`):

- `identity.json`: stable identity and schema version
- `chronicle.jsonl`: append-only local events
- `rhythms.json`: heartbeat schedule
- `approved-sources.json`: enabled feeds, interval, ETag and errors
- `memory/observations/<hash>.json`: immutable observation/provenance

The hash represents canonical source URL, source name and observation fields.
Each record carries its origin identity and observation timestamp.
Reimporting an identical record is idempotent. Different editions of the
same source item become separate version records. Record parsing verifies
content hashes on every import.

**Offline synchronization** uses signed, paginated JSON bundles:

```bash
export ELDRITCH_SYNC_KEY="$(openssl rand -hex 32)"
node host/cli.mjs sync export ./bundle-01.json
```

Safely deliver the bundle to a second, independently authorized ELDRITCH
node. Both nodes must be explicitly configured with the *same secret key*.
On that node:

```bash
export ELDRITCH_SYNC_KEY="PASTE_THE_SHARED_SECRET_IN_YOUR_LOCAL_SHELL"
node host/cli.mjs sync import /path/to/bundle-01.json
```

For more than 100 records, repeat the export with the `nextCursor` hash:

```bash
node host/cli.mjs sync export ./bundle-02.json NEXT_CURSOR_FROM_BUNDLE_01
```

Each bundle is protected by an HMAC-SHA256 signature and includes no
executable code. Import verifies the shared-key signature and each
observation hash. Never upload an unencrypted memory bundle or the secret
key to the Git repository. Treat the shared key as sensitive: possession
of it allows forging valid bundles.

**Important limitation:** This is *portable, eventually synchronized memory*,
not live distributed storage. It does not provide consensus, quorum writes,
cross-node leases, simultaneous writes, or conflict-free distributed state.
A future networked replication protocol will need node identities,
per-peer authorization, durable sync cursors and transactional storage.

### Backups

```bash
node host/cli.mjs backup ./backup-copy
```

The backup now includes approved feeds and observation memory in addition
to identity, journal, and schedules. Keep backup destinations outside the
active data directory. Do not merge raw journal files from separate
machines; only observation bundles support cross-node exchange.

## Hostinger Business Web Hosting adapter (prepared, NOT deployed)

Hostinger documentation currently offers managed Node.js applications
on Business Web Hosting, including "Other" Node applications. Supported
Node versions include 20, 22 and 24; use 22 if available. The actual
storage lifecycle and cron restrictions depend on your account.

Generate a self-contained deployment candidate on your Mac:

```bash
cd cores/gleam
gleam build --target javascript
node scripts/prepare-hostinger.mjs
```

This creates `cores/gleam/dist/hostinger/` containing the Node host and
compiled Gleam JavaScript. Gleam and Erlang need not be installed on the
target hosting environment. The output is not uploaded automatically.

Before deploying:

1. In hPanel, check whether the target Node app supports a custom project
   root / "Other" framework and which Node version is active.
2. Verify whether an **absolute persistent directory outside public web
   roots** survives app restarts and rebuild deployments. Set
   `ELDRITCH_NATIVE_DATA` to that verified directory.
3. Generate a random bearer token (`openssl rand -hex 32`) and set it as
   `ELDRITCH_NATIVE_TOKEN` using protected environment settings.
4. For a managed web application only, opt into the external reverse proxy:
   `ELDRITCH_NATIVE_WEB_MODE=1`, `ELDRITCH_NATIVE_HOST=0.0.0.0`.
   The app honors Hostinger's injected `PORT` value.
5. Require HTTPS at the Hostinger edge and restrict who can reach the
   authenticated endpoints. The only intentionally unauthenticated route
   is `/health`, which contains no private data.
6. Check that custom cron jobs can access a working Node binary and the
   same private directory used by the Node app.
7. Start with a **15-minute UTC** cron and the short-lived
   `node host/cli.mjs cycle` command. Use
   `scripts/hostinger-cron.example.sh` with account-specific paths.
8. Run one manual cycle, compare state before/after a restart, then conduct
   an intentional redeployment and verify that observations survive.
9. If storage is ephemeral, **do not deploy canonical state on the app
   filesystem**. Move canonical storage to an approved persistent MySQL
   backend or VPS before enabling autonomous observation.

All write endpoints require a bearer token. Do not publish your key,
your storage folder, or raw replication bundles.

The hosted web app is **not** equivalent to an always-on background
worker. A cron adapter can accomplish scheduled finite tasks without
implying uninterrupted CPU processing or permanent BEAM/OTP supervision.

### API endpoints (all except /health require bearer authentication)

- `GET /health`: basic health response
- `GET /api/v1/status`: organism and memory summary
- `GET /api/v1/events`: recent local journal
- `GET /api/v1/sources`: approved feeds and their status
- `GET /api/v1/memory?limit=30`: source-attributed memory
- `GET /api/v1/search?q=gleam`: simple memory text search
- `POST /api/v1/cycle`: bounded scheduled observation cycle
- `POST /api/v1/tick`: heartbeat-only tick
- `POST /api/v1/events`: manually append an allowlisted signal

For future scales, replace the file-per-observation prototype with a
database-backed append-only event/knowledge store before millions of
records or large multi-node usage. Inodes and database durability matter
more than making individual source files enormous.

### Official references

- https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/
- https://www.hostinger.com/support/which-server-capabilities-are-supported-at-hostinger/
- https://support.hostinger.com/en/articles/1583465-how-to-set-up-a-cron-job-at-hostinger
