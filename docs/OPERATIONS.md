# Operating ELDRITCH Genesis locally

## Prerequisites

Python 3.11 or newer and Git. No paid API keys, GPU, or external
services are needed to run Genesis. It is separate from StreamVault.

## Install on a Mac

\`\`\`bash
git clone https://github.com/mahmudshayan2248/eldritch.git
cd eldritch
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
eldritch init
eldritch status
\`\`\`

The SQLite database is created under ./data, which is ignored by Git.
Avoid placing private data or credentials in the repository.

## Basic workflow

\`\`\`bash
# Process due schedules and up to 10 jobs, then exit (cron-friendly).
eldritch tick

# Keep running locally until stopped.
eldritch run

# In another terminal, launch read-only private control API.
eldritch serve

# Check the same data from a browser on this computer:
# http://127.0.0.1:8765/health
# http://127.0.0.1:8765/api/v1/status
\`\`\`

Use Ctrl+C to stop the local loop. Restarting it reuses the same
entity identity, task queue, events, and persistent state.

## Explicit source approval

\`\`\`bash
eldritch sources add "Example News" https://example.org/feed.xml --interval 900
eldritch sources list
eldritch sources enable SOURCE_ID
eldritch sources poll SOURCE_ID
eldritch tick
eldritch observations
eldritch graph
\`\`\`

Use a real publicly accessible HTTPS RSS/Atom endpoint that permits
automated retrieval. Newly registered sources are disabled by default.
Entries discovered in a feed are recorded but their links are not
crawled. Rate limits and source terms remain your responsibility.

## Rules, jobs, and experiments

\`\`\`bash
eldritch rules list
eldritch events --limit 30
eldritch jobs add heartbeat
eldritch tick
eldritch jobs list --state done
eldritch experiments run --seed 42 --generations 30 --population 24
eldritch experiments list
\`\`\`

The experiment mutates numerical genomes against a deterministic
test objective; it cannot rewrite source code.

## Authenticated private API

By default the API binds only to 127.0.0.1 and does not accept POST
requests. To enable mutations, export a long random token before
starting the API:

\`\`\`bash
export ELDRITCH_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
eldritch serve
\`\`\`

Provide Authorization: Bearer YOUR_TOKEN for protected requests.
Do not bind to a publicly reachable address without HTTPS termination,
IP allowlisting, authentication, and appropriate firewall controls.

## Backups, audit and recovery

\`\`\`bash
eldritch verify
eldritch backup ./backups/eldritch-$(date +%Y%m%d).sqlite3
eldritch status
\`\`\`

Protect backup files: they can contain source records and operational
history. Verify backup restoration periodically. In a disaster,
restore a valid snapshot as the database at ELDRITCH_DATA_DIR after
stopping workers, then start again.

## Testing

\`\`\`bash
python -m unittest discover -s tests -v
python -m compileall -q src tests
\`\`\`

The GitHub Actions workflow runs tests on Python 3.11 and 3.13.

## Deployment status

As of Genesis v0.1, **localhost development and GitHub source control**
are the supported stages. Hostinger deployment has NOT been implemented
or verified. Shared hosting is not automatically a long-running worker
host. A future adapter may invoke bounded ticks through cron where
platform capabilities permit.
