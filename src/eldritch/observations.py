"""RSS/Atom/JSON-feed parsing and deduplicated observations."""
from __future__ import annotations
import hashlib
import json
import time
import uuid
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit
from .database import Database
from .events import EventJournal, encode
from .sources import SourceRegistry, fetch_public_https

ATOM = "{http://www.w3.org/2005/Atom}"

def _text(element, child):
    node = element.find(child)
    return (node.text or "").strip() if node is not None else ""

def parse_feed(data: bytes, format: str):
    if format == "json":
        payload = json.loads(data)
        entries = payload.get("items", []) if isinstance(payload, dict) else []
        if not isinstance(entries, list):
            raise ValueError("JSON feed items must be a list")
        for item in entries[:100]:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or item.get("id") or "")[:500]
            url = str(item.get("url") or item.get("external_url") or "")[:2048]
            guid = str(item.get("id") or url or title)[:2048]
            summary = str(item.get("summary") or "")[:1500]
            if title or url:
                yield {"title": title, "url": url, "guid": guid, "summary": summary}
        return

    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
        raise ValueError("DTD and XML entities are not allowed")
    root = ET.fromstring(data)
    if root.tag.endswith("rss") or root.tag == "rss":
        nodes = root.findall("./channel/item")
        for item in nodes[:100]:
            title = _text(item, "title")[:500]
            url = _text(item, "link")[:2048]
            guid = _text(item, "guid")[:2048] or url or title
            summary = _text(item, "description")[:1500]
            if title or url:
                yield {"title": title, "url": url, "guid": guid, "summary": summary}
    elif root.tag in (ATOM + "feed", "feed"):
        for item in list(root.findall(ATOM + "entry"))[:100]:
            title = _text(item, ATOM + "title")[:500]
            link = item.find(ATOM + "link")
            url = (link.get("href") or "")[:2048] if link is not None else ""
            guid = _text(item, ATOM + "id")[:2048] or url or title
            summary = _text(item, ATOM + "summary")[:1500]
            if title or url:
                yield {"title": title, "url": url, "guid": guid, "summary": summary}
    else:
        raise ValueError("Unsupported XML feed format")

class ObservationStore:
    def __init__(self, db: Database):
        self.db = db
        self.events = EventJournal(db)

    def record(self, source_id, item, *, now=None):
        stamp = time.time() if now is None else now
        stable = str(item.get("guid") or item.get("url") or item.get("title") or "")
        if not stable:
            raise ValueError("An observation requires a stable identifier")
        digest = hashlib.sha256(stable.encode("utf-8")).hexdigest()
        record_id = str(uuid.uuid4())
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            cursor = conn.execute(
                "INSERT OR IGNORE INTO observations "
                "(id,source_id,digest,created_at,title,target_url,content)"
                " VALUES(?,?,?,?,?,?,?)",
                (record_id, source_id, digest, stamp,
                 str(item.get("title") or "")[:500],
                 str(item.get("url") or "")[:2048], encode(item)))
            created = bool(cursor.rowcount)
            if not created:
                row = conn.execute(
                    "SELECT id FROM observations WHERE source_id=? AND digest=?",
                    (source_id, digest)).fetchone()
                record_id = row["id"]
            conn.commit()
        if created:
            self.events.emit("observation.created", {
                "id": record_id, "source_id": source_id,
                "title": str(item.get("title") or "")[:500]},
                key="observation.created:" + record_id)
        return record_id, created

    def list(self, *, source_id=None, limit=50):
        limit = max(1, min(200, limit))
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM observations WHERE source_id=? "
                "ORDER BY created_at DESC LIMIT ?" if source_id else
                "SELECT * FROM observations ORDER BY created_at DESC LIMIT ?",
                (source_id, limit) if source_id else (limit,)).fetchall()
        return [dict(row) | {"content": json.loads(row["content"])} for row in rows]

    def count(self):
        with self.db.connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM observations").fetchone()[0])

def observe_source(db, source_id, *, fetcher=None):
    registry = SourceRegistry(db)
    source = registry.get(source_id)
    if source is None or not source["enabled"]:
        raise ValueError("Source is missing or disabled")
    request = fetcher or (lambda url: fetch_public_https(url))
    try:
        data = request(source["url"])
        if not isinstance(data, bytes):
            raise ValueError("Source fetcher must return bytes")
        new = 0
        store = ObservationStore(db)
        for item in parse_feed(data, source["format"]):
            _, created = store.record(source_id, item)
            new += int(created)
        registry.record_status(source_id, "ok")
        EventJournal(db).emit("source.checked", {
            "source_id": source_id, "new": new})
        return {"source_id": source_id, "new": new}
    except Exception as exc:
        registry.record_status(source_id, "error:" + type(exc).__name__)
        raise
