"""Append-only event journal with optional idempotency keys."""
import json
import time
import uuid
from .database import Database

def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

def decode(value):
    return json.loads(value)

class EventJournal:
    def __init__(self, db: Database):
        self.db = db

    def emit(self, kind, payload=None, *, actor="system", key=None, now=None):
        if not kind or len(kind) > 128:
            raise ValueError("Invalid event kind")
        event_id = str(uuid.uuid4())
        stamp = time.time() if now is None else now
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                "INSERT OR IGNORE INTO events "
                "(event_id,created_at,kind,actor,payload,event_key) "
                "VALUES(?,?,?,?,?,?)",
                (event_id, stamp, kind, actor, encode(payload or {}), key))
            row = conn.execute(
                "SELECT * FROM events WHERE event_key=?" if key else
                "SELECT * FROM events WHERE event_id=?",
                (key,) if key else (event_id,)).fetchone()
            conn.commit()
        return self._view(row)

    @staticmethod
    def _view(row):
        output = dict(row)
        output["payload"] = decode(output["payload"])
        return output

    def list(self, *, after=0, limit=50):
        limit = max(1, min(500, limit))
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM events WHERE seq>? ORDER BY seq ASC LIMIT ?",
                (after, limit)).fetchall()
        return [self._view(row) for row in rows]

    def count(self):
        with self.db.connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0])
