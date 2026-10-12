// Private Node entrypoint for the Gleam core (port adapter, not the brain).
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import {
  birth, status, events, tick, recordSignal, evolve, backup,
} from "./runtime.mjs";

function output(value) {
  console.log(JSON.stringify(value, null, 2));
}

function verify(token, supplied) {
  if (!token || token.length < 32 || typeof supplied !== "string") return false;
  const expected = Buffer.from("Bearer " + token, "utf8");
  const actual = Buffer.from(supplied, "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function respond(response, code, value) {
  const content = JSON.stringify(value);
  response.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(content),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(content);
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw) > 8192) {
        reject(new Error("Request body exceeds limit"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); }
      catch { reject(new Error("Malformed JSON")); }
    });
    request.on("error", reject);
  });
}

export function serve() {
  const bind = process.env.ELDRITCH_NATIVE_HOST || "127.0.0.1";
  if (bind !== "127.0.0.1" && bind !== "::1" && bind !== "localhost") {
    throw new Error("Remote HTTP binding is disabled in the Genesis prototype");
  }
  const port = Number(process.env.ELDRITCH_NATIVE_PORT || 8766);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid control-plane port");
  }
  const token = process.env.ELDRITCH_NATIVE_TOKEN || "";
  birth();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/health" && request.method === "GET") {
        return respond(response, 200, { ok: true, service: "eldritch-native" });
      }
      if (!verify(token, request.headers.authorization)) {
        return respond(response, 401, { error: "Valid bearer token required" });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/status") {
        return respond(response, 200, { data: status() });
      }
      if (request.method === "GET" && url.pathname === "/api/v1/events") {
        const limit = Number(url.searchParams.get("limit") || 30);
        return respond(response, 200, { data: events(undefined, limit) });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/tick") {
        return respond(response, 200, { data: tick() });
      }
      if (request.method === "POST" && url.pathname === "/api/v1/events") {
        const body = await parseBody(request);
        if (typeof body.kind !== "string") throw new Error("Event kind is required");
        return respond(response, 202, {
          data: recordSignal(body.kind, body.magnitude ?? 1, {
            key: typeof body.key === "string" ? body.key : null,
          }),
        });
      }
      return respond(response, 404, { error: "Endpoint not found" });
    } catch (error) {
      return respond(response, 400, { error: String(error.message) });
    }
  });
  server.listen(port, bind, () => {
    console.log("ELDRITCH native API listening on " + bind + ":" + port);
  });
  const timer = setInterval(() => {
    try { tick(); } catch (error) { console.error("tick failed:", error.message); }
  }, 5_000);
  server.on("close", () => clearInterval(timer));
  return server;
}

export function main(argv = process.argv.slice(2)) {
  const command = argv[0] || "status";
  switch (command) {
    case "init": return output(birth());
    case "status": return output(status());
    case "events": return output(events(undefined, Number(argv[1] || 30)));
    case "tick": return output(tick());
    case "run": {
      const interval = Number(process.env.ELDRITCH_NATIVE_POLL_MS || 5000);
      if (!Number.isSafeInteger(interval) || interval < 1000 || interval > 60000) {
        throw new Error("Poll interval must be between 1 and 60 seconds");
      }
      birth();
      tick();
      setInterval(() => {
        try { tick(); } catch (error) { console.error(error.message); }
      }, interval);
      return output({ running: true, pollMs: interval });
    }
    case "record": {
      const kind = argv[1];
      const magnitude = Number(argv[2] || 1);
      return output(recordSignal(kind, magnitude));
    }
    case "experiment": return output(evolve(Number(argv[1] || 13)));
    case "backup": {
      if (!argv[1]) throw new Error("Backup destination is required");
      return output(backup(argv[1]));
    }
    case "serve": return serve();
    default: throw new Error("Unknown command: " + command);
  }
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  try { main(); }
  catch (error) {
    console.error("ELDRITCH error:", error.message);
    process.exitCode = 2;
  }
}
