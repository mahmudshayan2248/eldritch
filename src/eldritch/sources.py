"""Approved-source registry and bounded HTTPS retrieval.

Only explicitly registered sources are polled. Connections pin a DNS-validated
public IP, disable redirects, verify TLS hostnames, and bound response size.
"""
from __future__ import annotations
import http.client
import ipaddress
import socket
import ssl
import time
import uuid
from urllib.parse import urlsplit
from .database import Database
from .events import encode
from .jobs import JobQueue

def validate_url(url: str) -> tuple[str, str]:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Sources require a public HTTPS URL")
    if parsed.username or parsed.password or parsed.port not in (None, 443):
        raise ValueError("Credentials and custom ports are not permitted")
    if len(url) > 2048 or any(ord(ch) < 32 for ch in url):
        raise ValueError("Invalid source URL")
    host = parsed.hostname.rstrip(".").lower()
    if host in ("localhost",) or host.endswith((".localhost", ".local", ".internal")):
        raise ValueError("Private network hostnames are forbidden")
    # DNS may return both private and public addresses; reject mixed answers.
    try:
        info = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError("Source hostname cannot be resolved") from exc
    ips = list(dict.fromkeys(item[4][0] for item in info))
    if not ips or any(not ipaddress.ip_address(ip).is_global for ip in ips):
        raise ValueError("Source must resolve only to publicly routable IPs")
    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query
    return host, path

class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, hostname, selected_ip, *, timeout):
        super().__init__(hostname, port=443, timeout=timeout,
                         context=ssl.create_default_context())
        self._selected_ip = selected_ip

    def connect(self):
        sock = socket.create_connection(
            (self._selected_ip, 443), timeout=self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except Exception:
            sock.close()
            raise

def fetch_public_https(url: str, *, max_bytes=1048576, timeout=12) -> bytes:
    host, path = validate_url(url)
    # Resolve and validate again as close as possible to connecting.
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    ips = [item[4][0] for item in addresses]
    if any(not ipaddress.ip_address(ip).is_global for ip in ips):
        raise ValueError("Unsafe DNS result")
    conn = _PinnedHTTPSConnection(host, ips[0], timeout=timeout)
    try:
        conn.request("GET", path, headers={
            "User-Agent": "ELDRITCH-Genesis/0.1 (opt-in feed observer)",
            "Accept": "application/rss+xml,application/atom+xml,application/feed+json,"
                      "application/json,application/xml,text/xml",
            "Accept-Encoding": "identity",
            "Connection": "close",
        })
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"Source returned HTTP {response.status}")
        length = response.getheader("Content-Length")
        if length and int(length) > max_bytes:
            raise ValueError("Source response exceeds size limit")
        data = response.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("Source response exceeds size limit")
        return data
    finally:
        conn.close()

class SourceRegistry:
    def __init__(self, db: Database):
        self.db = db

    def add(self, name, url, *, format="rss", interval_seconds=900, enabled=False):
        validate_url(url)
        if not name or len(name) > 128:
            raise ValueError("Invalid source name")
        if format not in ("rss", "json") or interval_seconds < 60:
            raise ValueError("Invalid format or interval")
        source_id = str(uuid.uuid4())
        now = time.time()
        with self.db.connect() as conn:
            conn.execute(
                "INSERT INTO sources(id,name,url,format,interval_seconds,"
                "next_due,enabled,created_at) VALUES(?,?,?,?,?,?,?,?)",
                (source_id, name, url, format, interval_seconds,
                 now, int(enabled), now))
        return self.get(source_id)

    def get(self, source_id):
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        return dict(row) if row else None

    def list(self):
        with self.db.connect() as conn:
            rows = conn.execute("SELECT * FROM sources ORDER BY name").fetchall()
        return [dict(row) for row in rows]

    def set_enabled(self, source_id, enabled):
        with self.db.connect() as conn:
            changed = conn.execute(
                "UPDATE sources SET enabled=?,next_due=? WHERE id=?",
                (int(enabled), time.time(), source_id)).rowcount
        return bool(changed)

    def record_status(self, source_id, status):
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE sources SET last_checked=?,last_status=? WHERE id=?",
                (time.time(), str(status)[:250], source_id))

    def tick(self, *, now=None, limit=25):
        stamp = time.time() if now is None else now
        count = 0
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute(
                "SELECT * FROM sources WHERE enabled=1 AND next_due<=? "
                "ORDER BY next_due LIMIT ?", (stamp, limit)).fetchall()
            for row in rows:
                due = row["next_due"]
                interval = row["interval_seconds"]
                missed = int((stamp - due) // interval) + 1
                unique_key = f"source:{row['id']}:{int(due*1000)}"
                conn.execute(
                    "INSERT OR IGNORE INTO jobs "
                    "(id,kind,payload,available_at,idempotency_key,"
                    "created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), "observe_source",
                     encode({"source_id": row["id"]}), stamp,
                     unique_key, stamp, stamp))
                conn.execute("UPDATE sources SET next_due=? WHERE id=?",
                             (due + missed * interval, row["id"]))
                count += 1
            conn.commit()
        return count
