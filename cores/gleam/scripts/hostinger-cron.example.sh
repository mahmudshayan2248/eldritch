#!/bin/sh
# EXAMPLE ONLY. Replace the paths after checking SSH and Node availability.
set -eu
APP_DIR="/home/YOUR_HOSTINGER_USERNAME/eldritch-node-app"
export ELDRITCH_NATIVE_DATA="/home/YOUR_HOSTINGER_USERNAME/eldritch-private"
cd "$APP_DIR"
exec node host/cli.mjs cycle
