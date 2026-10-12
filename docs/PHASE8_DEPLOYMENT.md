# ELDRITCH — Phase 8: Deployment Readiness and Real-World Validation

**Status:** Implemented as a gated *release candidate* on private branch
`feature/phase8-deployment`. It inherits Phases 1–7. **Neither Hostinger
nor the physical Windows Mac mini has been accessed or deployed to.**
Automated tests cover isolated local processes only; site-specific
evidence must be obtained from real environments.

The goal of Phase 8 is to distinguish **tested code** from **measured
production readiness**, without presenting simulated tests as proof that
Hostinger shared hosting can sustain a multi-node service.

## 1. What is implemented

- A separate-process storage challenge and verification mechanism.
  It records identity, journal count and a random challenge in the
  private runtime directory; a *different process ID* must observe the
  same challenge within 48 hours.
- An immutable, SHA-256 *release inventory* for the compiled Hostinger
  package; missing, modified, unexpected and symlinked package files
  fail verification.
- A complete read-only *restore rehearsal* into a fresh disposable
  directory, including snapshot hashes, organism replay, safety state,
  worker queue and core diagnostics.
- A separate-OS-process *topology drill*: coordinator startup,
  termination, restart against the same data directory, authenticated
  remote worker claim/completion over actual loopback HTTP, verified
  result, and identity continuity.
- A stronger Hostinger preflight that requires **both** the
  cross-process storage proof and verified release inventory, in
  addition to Phase 7 diagnostics and explicitly configured attestations.
- Regression tests for tampering, failed proofs, worker recovery and
  backups, exercised by GitHub Actions.

**Important:** Cross-process verification is not a trusted receipt from
Hostinger; it does not know whether the process was genuinely restarted
by hPanel, whether the volume will survive a provider migration, or
whether external TLS was configured correctly. Operator-side tests are
still mandatory.

## 2. Local workstation verification

Stop any old ELDRITCH Node daemon using Ctrl+C.

```bash
cd ~/Desktop/eldritch-native
git fetch origin
git switch feature/phase8-deployment
git pull --ff-only origin feature/phase8-deployment

cd cores/gleam
gleam test --target javascript
gleam build --target javascript
node --test host/*.test.mjs
node scripts/validate-topology.mjs
node scripts/validate-network-failures.mjs
```

The Phase 10 network-failure harness starts separate coordinator and worker
processes behind a temporary loopback HTTP proxy. It deliberately drops a
committed claim response and worker completion requests, then verifies lease
recovery, expiry and reassignment, stale-receipt rejection, coordinator
restart continuity, and bounded dead-letter handling. It uses isolated
temporary data only; it does not validate Hostinger, external HTTPS, or the
physical worker.

The last command always uses a **temporary isolated directory** and
listens exclusively on `127.0.0.1`. It spawns two separate coordinator
processes sequentially and a separate worker process. It does not
use your real worker secret or modify the permanent organism identity.

Expected final report includes:

```json
{
  "mode": "local-loopback-simulation",
  "passed": true,
  "coordinatorRestarted": true,
  "identityPreserved": true,
  "verifiedResult": true,
  "realHostingerValidated": false,
  "physicalMacMiniValidated": false
}
```

Those booleans are computed by the drill, not Hostinger attestations.

## 3. Build and verify the deployment candidate

```bash
node scripts/prepare-hostinger.mjs
node host/cli.mjs ops release verify "$PWD/dist/hostinger"
```

The first command compiles **no new sources**. Build Gleam JavaScript
before packaging. It copies the already-built Node/Gleam host into
`dist/hostinger/`, adds a `release-manifest.json` with every package
file's SHA-256 digest, and verifies the result.

When GitHub Actions builds, the release report records `GITHUB_SHA`
as an identifier; local builds without that variable record
`unrecorded`. The manifest contains no credentials and is **not a
cryptographic signature**. An attacker able to alter both source code
and the manifest can forge a matching hash. Use GitHub access control,
review and protected deployment credentials.

Before deploying, save both this release and the last known-good
release separately. Do not upload the `.eldritch-native` data
directory into the web root.

## 4. Storage persistence test — real Hostinger steps

You must determine the **actual Hostinger account paths** and which
Node/cron execution environment you are using. Do not copy placeholder
paths, enable externally accessible ports, or paste secrets into GitHub.

Choose a private directory OUTSIDE any public document root. Point
`ELDRITCH_NATIVE_DATA` at its absolute path. On the *target server*:

```bash
node host/cli.mjs init
node host/cli.mjs ops doctor
node host/cli.mjs ops persistence prepare
```

Now independently restart/redeploy the managed Node application
using the supported hPanel procedure. This is the **human-controlled
test step** and cannot be verified merely by asking ELDRITCH to
print a different PID.

After the restart, on the same server and with the SAME private
data directory:

```bash
node host/cli.mjs ops persistence verify
node host/cli.mjs ops persistence status
node host/cli.mjs ops doctor
```

The check fails if the challenge is missing, corrupted, expired, the
journal has been truncated, the identity changed, or the recorded
preparation PID is the same as the verification PID. It expires after
48 hours so stale test evidence cannot satisfy preflight indefinitely.

**Important:** Separate CLI invocations already have separate PIDs.
The program therefore cannot prove that an *app redeployment* really
occurred. Manually record the hPanel restart date, path, execution
method, and post-restart evidence. Repeat the procedure after an
actual code deployment as well as a simple process restart.

## 5. Backup and isolated restoration

With your private `ELDRITCH_NATIVE_DATA` set:

```bash
node host/cli.mjs backup /private/backup/location/eldritch-backup-001
node host/cli.mjs backup verify /private/backup/location/eldritch-backup-001
node host/cli.mjs ops restore-drill /private/backup/location/eldritch-backup-001
```

The backup must be located **outside** the live data directory.
The restore rehearsal verifies the original snapshot, copies to a
fresh temporary directory, verifies the replica, and reads the
organism, safety, worker queue, and diagnostics. The copy is deleted
afterwards. **It never restores over production**.

Backup storage should be off-host or independently secured before
calling the service resilient. If a real restore is needed, stop the
application, ensure the backup is intact, preserve the broken state
for forensics, and perform a separate carefully reviewed restore.

## 6. Controlled web/cron rollout

The packaged `.env.example` keeps external binding and all Hostinger
attestations OFF by default. Verify the private path and release
artifact from the actual target:

```bash
node host/cli.mjs ops release verify /absolute/path/to/deployed/app
node host/cli.mjs ops preflight
```

The application requires the following **private environment**
configuration for external managed-web mode, AFTER evidence is
collected:

```text
ELDRITCH_NATIVE_DATA=/absolute/path/to/private/persistent/state
ELDRITCH_RELEASE_ROOT=/absolute/path/to/deployed/app
ELDRITCH_NATIVE_WEB_MODE=1
ELDRITCH_NATIVE_HOST=0.0.0.0
ELDRITCH_NATIVE_TOKEN=<unique-long-random-value>
ELDRITCH_HOSTING_PERSISTENCE_VERIFIED=1
ELDRITCH_HOSTING_TLS_VERIFIED=1
ELDRITCH_HOSTING_SINGLE_WRITER_VERIFIED=1
ELDRITCH_HOSTING_CRON_VERIFIED=1
```

The final four flags are **your attestations** after direct inspection,
not checks performed by ELDRITCH. The app will refuse external
startup unless all automatic checks and operator attestations pass.

Only after the managed Node application and HTTPS reverse proxy have
been verified should you consider one scheduled bounded cycle.
Do not assume a persistent background worker or an uninterrupted
Node process on Hostinger Business shared hosting.

Before enabling scheduled tasks verify: Node binary path, writable
persistent directory, cron concurrency/timeout behavior, shared data
path between cron and web, maximum allowed frequency, and restart
behavior. If those are uncertain, keep cron disabled.

The coordinator is **single-writer**. Cross-host writable state or
multiple independent coordinator instances require a transactionally
shared database with proper locks and fencing; a copied JSON file is
not sufficient.

## 7. Physical Windows Mac mini onboarding

Only after HTTPS and coordinator readiness have been verified:

1. Provision a distinct scoped worker ID locally with
   `node host/cli.mjs mesh provision mac-mini-01`. Store the
   one-time token in a private secret store, never in GitHub.
2. Install Node 20+ on the Windows Mac mini and deploy a matching
   verified worker package. Set worker environment variables privately.
3. Start with **one** worker polling cycle and a harmless bounded job.

```powershell
$env:ELDRITCH_COORDINATOR_URL = "https://YOUR_VERIFIED_HOST"
$env:ELDRITCH_WORKER_ID = "mac-mini-01"
$env:ELDRITCH_WORKER_TOKEN = "PASTE_PRIVATE_SCOPED_TOKEN"
node host/worker.mjs once
```

4. Inspect coordinator `mesh jobs` and `mesh workers` and confirm
   the actual worker ID completed the expected job.
5. Disconnect the Mac mini; arrange a second approved worker, or use
   `mesh local-once host-local` from the coordinator's actual
   private directory after a lease expires. Confirm no stale work is
   accepted after reconnection.
6. Test a genuine Windows restart / network loss, and record timing,
   failure counts, and safe retries. Only after that consider
   Task Scheduler automation.

The coordinator should NOT expose open SSH/RDP access merely to
allow the worker to poll. The worker makes outbound HTTPS requests.

## 8. Required release gates and rollback plan

Before merging Phase 8 into stable `main` or enabling production:

- [ ] Fresh clone builds on your Mac, with the full test suite passing.
- [ ] Actual managed hosting Node version and process limits confirmed.
- [ ] Private storage survives real hPanel restart AND redeployment.
- [ ] Verified release manifest matches deployed package.
- [ ] TLS termination and scoped token permissions checked from outside.
- [ ] Only a single authoritative coordinator can mutate state.
- [ ] Cron and web use the same private durable storage, without overlaps.
- [ ] Physical Mac mini authenticates and finishes a bounded remote task.
- [ ] Forced network outage and stale lease recovery observed on real hosts.
- [ ] Off-host backup and restore rehearsal confirmed.
- [ ] Emergency stop, manual resume and audit verified on the deployment.
- [ ] Previous release and verified snapshot retained for safe rollback.

The **rollout/rollback actions themselves are intentionally manual**.
The current tool does not remotely change Hostinger settings, push
code to production or overwrite production state. A checksum check and
successful GitHub Actions pipeline do not by themselves authorize
deployment.

## 9. Truthful status

Phase 8 automates candidate testing and prepares **repeatable real-world
validation procedures**. It cannot complete the physical tests
without access to the Hostinger Node runtime and Windows Mac mini.

Automated CI success means the release *candidate* has working
simulations and integration checks. It does not mean the real ELDRITCH
service is online or reliably distributed.

**Next after Phase 8:** gather the physical validation results,
address discovered blockers, then consider deploying a reviewed,
single-coordinator canary before a production merge.
