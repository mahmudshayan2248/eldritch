#!/usr/bin/env bash
# Start ELDRITCH's real neural control center on localhost.
# Isolated data and credential by default. Never binds publicly.
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required." >&2
  exit 1
fi
if ! command -v gleam >/dev/null 2>&1; then
  echo "Gleam 1.15+ is required. Install with: brew install gleam erlang" >&2
  exit 1
fi

if [ -z "$(printenv ELDRITCH_NATIVE_PORT || true)" ]; then
  export ELDRITCH_NATIVE_PORT=8777
fi
if [ -z "$(printenv ELDRITCH_NATIVE_DATA || true)" ]; then
  export ELDRITCH_NATIVE_DATA="$HOME/.eldritch-phase25-console"
fi
if [ -z "$(printenv ELDRITCH_NATIVE_TOKEN || true)" ]; then
  export ELDRITCH_NATIVE_TOKEN="$(openssl rand -hex 32)"
fi
export ELDRITCH_NATIVE_HOST="127.0.0.1"
export ELDRITCH_NATIVE_WEB_MODE="0"

if ! [[ "$ELDRITCH_NATIVE_PORT" =~ ^[0-9]+$ ]] ||
   [ "$ELDRITCH_NATIVE_PORT" -lt 1024 ] ||
   [ "$ELDRITCH_NATIVE_PORT" -gt 65535 ]; then
  echo "Choose a local TCP port from 1024 to 65535." >&2
  exit 1
fi
if command -v lsof >/dev/null 2>&1 &&
   lsof -nP -iTCP:"$ELDRITCH_NATIVE_PORT" -sTCP:LISTEN 2>/dev/null | grep -q .; then
  echo "Port $ELDRITCH_NATIVE_PORT is already occupied; stop the old server or select another port." >&2
  exit 1
fi

echo "Building the real ELDRITCH Gleam adapter..."
gleam build --target javascript
node host/cli.mjs init >/dev/null

URL="http://127.0.0.1:$ELDRITCH_NATIVE_PORT/"
echo ""
echo "ELDRITCH NEURAL COMMAND CENTER"
echo "URL: $URL"
echo "Login token (do not share): $ELDRITCH_NATIVE_TOKEN"
echo "Data directory: $ELDRITCH_NATIVE_DATA"
echo "Paste the login token into the dashboard's local prompt."
echo "Press Ctrl+C to stop. Nothing is deployed."
echo ""

if command -v open >/dev/null 2>&1; then
  (sleep 2; open "$URL" >/dev/null 2>&1 || true) &
fi

exec node host/cli.mjs serve
