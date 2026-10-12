# ELDRITCH Native Genesis

**Gleam** is the primary decision/state language in this experimental branch.
The same source code runs on **JavaScript/Node.js** and **Erlang/BEAM**.

No GPU, paid AI API, database server or Docker is required for local tests.

## Install

On macOS with Homebrew:

~~~bash
brew install gleam erlang
cd cores/gleam
gleam test --target javascript
gleam test --target erlang
gleam build --target javascript
~~~

## Run the Node adapter

~~~bash
node host/cli.mjs init
node host/cli.mjs status
node host/cli.mjs tick
node host/cli.mjs run
~~~

The 'run' mode ticks periodically until Ctrl+C; 'tick' executes one
bounded step and exits, making it usable from cron if hosting supports it.

Everything is persisted under `.eldritch-native/` by default, which
is Git-ignored. You can choose another location with `ELDRITCH_NATIVE_DATA`.

## Test persistence and controlled behavior

~~~bash
node host/cli.mjs record heartbeat 3
node host/cli.mjs record discovery 2
node host/cli.mjs events
node host/cli.mjs status
node host/cli.mjs experiment 42
node --test host/runtime.test.mjs
node host/cli.mjs backup ./backup-copy
~~~

The experiment mutates *numeric parameters only*. It does not mutate,
execute, or deploy source code.

## Private control API

~~~bash
export ELDRITCH_NATIVE_TOKEN="$(openssl rand -hex 32)"
node host/cli.mjs serve
~~~

The service listens at `http://127.0.0.1:8766` by default.

~~~bash
curl http://127.0.0.1:8766/health
curl -H "Authorization: Bearer $ELDRITCH_NATIVE_TOKEN" \
  http://127.0.0.1:8766/api/v1/status
~~~

Binding to external IP addresses is disabled in Genesis. The API is
not production-hardened; do not put it directly on the public internet.

## BEAM supervision

The Erlang/OTP adapter demonstrates a supervised worker that calls the
compiled Gleam core. From this directory:

~~~bash
gleam build --target erlang
mkdir -p build/native-otp
erlc -o build/native-otp beam/*.erl
erl -noshell -pa build/dev/erlang/*/ebin -pa build/native-otp \
  -s eldritch_smoke main -s init stop
~~~

The smoke test checks that OTP restarts an intentionally terminated
worker. A full durable BEAM runtime has **not** yet been implemented.

## Compatibility / hosting

Gleam source compiles to JavaScript without needing Gleam installed
on a production Node host. Erlang/OTP needs a compatible BEAM runtime.
Hostinger shared-hosting suitability, background-process lifetime,
cron limitations, and storage durability must be verified before launch.

See [ADR-0001](../../docs/ADR-0001-GLEAM-CORE.md) for architecture.
