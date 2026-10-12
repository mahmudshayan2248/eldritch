"""Private JSON control API. Read-only by default, localhost bind."""
from __future__ import annotations
import hmac
import json
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from .worker import Runtime

log = logging.getLogger("eldritch.api")
MAX_BODY = 32768

def make_handler(runtime: Runtime):
    class Handler(BaseHTTPRequestHandler):
        server_version = "ELDRITCH/0.1"
        sys_version = ""

        def _respond(self, status, body):
            data = json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)

        def _authorized(self):
            expected = runtime.settings.api_token
            if not expected:
                return True
            supplied = self.headers.get("Authorization", "")
            return hmac.compare_digest(supplied, "Bearer " + expected)

        def do_GET(self):
            parts = urlsplit(self.path)
            path, query = parts.path, parse_qs(parts.query)
            if path == "/health":
                self._respond(200, {"ok": runtime.db.check() == "ok",
                                    "service": "eldritch-genesis"})
                return
            if not self._authorized():
                self._respond(401, {"error": "Authentication required"})
                return
            try:
                limit = int(query.get("limit", ["50"])[0])
                if path == "/api/v1/status":
                    result = runtime.status()
                elif path == "/api/v1/events":
                    after = int(query.get("after", ["0"])[0])
                    result = runtime.journal.list(after=after, limit=limit)
                elif path == "/api/v1/jobs":
                    result = runtime.jobs.list(
                        state=query.get("state", [None])[0], limit=limit)
                elif path == "/api/v1/sources":
                    result = runtime.sources.list()
                elif path == "/api/v1/observations":
                    result = runtime.observations.list(limit=limit)
                elif path == "/api/v1/graph":
                    result = {"counts": runtime.graph.counts(),
                              "top": runtime.graph.top(limit=limit)}
                elif path == "/api/v1/experiments":
                    result = runtime.lab.list(limit=limit)
                elif path == "/api/v1/schedules":
                    result = runtime.scheduler.list()
                elif path == "/api/v1/rules":
                    result = runtime.rules.list()
                else:
                    self._respond(404, {"error": "Unknown endpoint"})
                    return
                self._respond(200, {"data": result})
            except (ValueError, TypeError) as exc:
                self._respond(400, {"error": str(exc)})

        def do_POST(self):
            # All mutations require explicit bearer auth, even on localhost.
            if not runtime.settings.api_token or not self._authorized():
                self._respond(403, {"error": "Write API disabled without a token"})
                return
            if urlsplit(self.path).path != "/api/v1/jobs":
                self._respond(404, {"error": "Unknown endpoint"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 1 or length > MAX_BODY:
                    raise ValueError("Invalid request size")
                content = self.rfile.read(length)
                payload = json.loads(content)
                if not isinstance(payload, dict):
                    raise ValueError("A JSON object is required")
                job = runtime.jobs.enqueue(
                    payload["kind"], payload.get("payload"),
                    key=payload.get("idempotency_key"))
                self._respond(202, {"data": job})
            except (KeyError, ValueError, TypeError) as exc:
                self._respond(400, {"error": str(exc)})

        def log_message(self, format, *args):
            log.info("%s - %s", self.address_string(), format % args)

    return Handler

def serve(runtime: Runtime):
    address = (runtime.settings.host, runtime.settings.port)
    server = ThreadingHTTPServer(address, make_handler(runtime))
    log.info("Control API listening at http://%s:%s", *address)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
