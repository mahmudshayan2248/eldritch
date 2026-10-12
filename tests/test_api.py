"""Local HTTP control API read/write authorization tests."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from dataclasses import replace
from http.server import ThreadingHTTPServer
from pathlib import Path
from eldritch.api import make_handler
from eldritch.config import Settings
from eldritch.worker import Runtime

class APITests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        settings = replace(
            Settings.from_env(data_dir=Path(self.tmp.name) / "data"),
            api_token="t" * 40)
        self.runtime = Runtime(settings)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0),
                                          make_handler(self.runtime))
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, path, *, token=False, body=None):
        headers = {}
        if token:
            headers["Authorization"] = "Bearer " + self.runtime.settings.api_token
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.server.server_port}{path}",
            data=json.dumps(body).encode() if body is not None else None,
            headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_health_is_public_but_details_require_token(self):
        status, result = self.request("/health")
        self.assertEqual(status, 200)
        self.assertTrue(result["ok"])
        self.assertEqual(self.request("/api/v1/status")[0], 401)
        self.assertEqual(self.request("/api/v1/status", token=True)[0], 200)

    def test_mutations_require_token(self):
        status, _ = self.request(
            "/api/v1/jobs", body={"kind": "heartbeat"})
        self.assertEqual(status, 403)
        status, result = self.request(
            "/api/v1/jobs", token=True, body={"kind": "heartbeat"})
        self.assertEqual(status, 202)
        self.assertEqual(result["data"]["kind"], "heartbeat")
        self.assertEqual(self.runtime.jobs.counts()["pending"], 1)

    def test_rejects_unknown_job(self):
        status, _ = self.request(
            "/api/v1/jobs", token=True, body={"kind": "shell"})
        self.assertEqual(status, 400)

if __name__ == "__main__":
    unittest.main()
