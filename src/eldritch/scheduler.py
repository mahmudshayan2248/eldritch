"""Crash-safe interval schedules. One due slot enqueues at most once."""
import time
import uuid
from .database import Database
from .events import EventJournal, encode, decode
from .jobs import ALLOWED_KINDS

class Scheduler:
    def __init__(self, db: Database):
        self.db = db
        self.events = EventJournal(db)

    def add(self, name, kind, *, interval_seconds, payload=None,
            start_at=None, enabled=True):
        if kind not in ALLOWED_KINDS:
            raise ValueError("Unknown job kind")
        if not name or len(name) > 128:
            raise ValueError("Invalid schedule name")
        if not 5 <= interval_seconds <= 31536000:
            raise ValueError("Schedule interval must be 5 seconds or longer")
        now = time.time()
        with self.db.connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO schedules "
                "(id,job_kind,payload,interval_seconds,next_due,enabled,created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (name, kind, encode(payload or {}), interval_seconds,
                 now if start_at is None else start_at, int(enabled), now))
        return self.get(name)

    def get(self, name):
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM schedules WHERE id=?", (name,)).fetchone()
        if row is None:
            return None
        item = dict(row)
        item["payload"] = decode(item["payload"])
        return item

    def list(self):
        with self.db.connect() as conn:
            rows = conn.execute("SELECT * FROM schedules ORDER BY id").fetchall()
        return [dict(row) | {"payload":decode(row["payload"])} for row in rows]

    def set_enabled(self, name, enabled):
        with self.db.connect() as conn:
            changed = conn.execute(
                "UPDATE schedules SET enabled=? WHERE id=?",
                (int(enabled), name)).rowcount
        return bool(changed)

    def tick(self, *, now=None, limit=100):
        stamp = time.time() if now is None else now
        queued = []
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            due = conn.execute(
                "SELECT * FROM schedules WHERE enabled=1 AND next_due<=? "
                "ORDER BY next_due ASC LIMIT ?", (stamp, limit)).fetchall()
            for schedule in due:
                due_time = schedule["next_due"]
                interval = schedule["interval_seconds"]
                task_id = str(uuid.uuid4())
                event_key = f"schedule:{schedule['id']}:{int(due_time * 1000)}"
                conn.execute(
                    "INSERT OR IGNORE INTO jobs "
                    "(id,kind,payload,available_at,idempotency_key,"
                    "created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (task_id, schedule["job_kind"], schedule["payload"], stamp,
                     event_key, stamp, stamp))
                # Missed intervals are coalesced, not blindly replayed.
                missed = int((stamp - due_time) // interval) + 1
                next_due = due_time + missed * interval
                conn.execute("UPDATE schedules SET next_due=? WHERE id=?",
                             (next_due, schedule["id"]))
                queued.append((task_id, schedule["job_kind"], event_key))
            conn.commit()
        for task_id, kind, key in queued:
            self.events.emit("job.queued", {"id": task_id, "kind": kind},
                             key="job.queued:" + task_id)
        return len(queued)
