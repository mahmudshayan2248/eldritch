"""Declarative, bounded event-to-job rules. No arbitrary code execution."""
import time
import uuid
from .database import Database
from .events import EventJournal, encode, decode

TRIGGER_KINDS = frozenset({
    "observation.created", "source.checked", "experiment.completed",
    "job.failed", "entity.initialized",
})
ACTION_KINDS = frozenset({"index_observation", "summarize", "heartbeat"})

class Rulebook:
    def __init__(self, db: Database):
        self.db = db
        self.events = EventJournal(db)

    def add(self, name, event_kind, job_kind, *, payload=None):
        if event_kind not in TRIGGER_KINDS or job_kind not in ACTION_KINDS:
            raise ValueError("Only allowlisted event triggers and actions are supported")
        if not name or len(name) > 128:
            raise ValueError("Rule name must be 1 to 128 characters")
        with self.db.connect() as conn:
            conn.execute(
                "INSERT INTO rules(id,name,event_kind,job_kind,job_payload)"
                " VALUES(?,?,?,?,?)",
                (str(uuid.uuid4()), name, event_kind,
                 job_kind, encode(payload or {})))
        self.events.emit("rule.created", {"name": name, "event_kind": event_kind})
        return name

    def list(self):
        with self.db.connect() as conn:
            rows = conn.execute("SELECT * FROM rules ORDER BY name").fetchall()
        return [dict(r) | {"job_payload":decode(r["job_payload"])} for r in rows]

    def set_enabled(self, name, enabled):
        with self.db.connect() as conn:
            cur = conn.execute("UPDATE rules SET enabled=? WHERE name=?",
                               (int(enabled), name))
        return bool(cur.rowcount)

    def tick(self, *, now=None, limit=100):
        stamp = time.time() if now is None else now
        jobs = []
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            pairs = conn.execute(
                """SELECT e.seq, e.kind, e.payload, r.id AS rule_id,
                r.job_kind, r.job_payload
                FROM events e JOIN rules r ON e.kind=r.event_kind
                LEFT JOIN rule_firings f
                 ON f.rule_id=r.id AND f.event_seq=e.seq
                WHERE r.enabled=1 AND f.rule_id IS NULL
                ORDER BY e.seq ASC LIMIT ?""", (limit,)).fetchall()
            for p in pairs:
                conn.execute(
                    "INSERT OR IGNORE INTO rule_firings"
                    "(rule_id,event_seq,created_at) VALUES(?,?,?)",
                    (p["rule_id"], p["seq"], stamp))
                task_id = str(uuid.uuid4())
                payload = decode(p["job_payload"])
                payload["event_seq"] = p["seq"]
                payload["event_kind"] = p["kind"]
                payload["event_payload"] = decode(p["payload"])
                key = f"rule:{p['rule_id']}:{p['seq']}"
                conn.execute(
                    "INSERT OR IGNORE INTO jobs"
                    "(id,kind,payload,available_at,idempotency_key,"
                    "created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (task_id, p["job_kind"], encode(payload), stamp,
                     key, stamp, stamp))
                jobs.append((task_id, p["job_kind"]))
            conn.commit()
        for job_id, kind in jobs:
            self.events.emit("job.queued", {"id": job_id, "kind": kind},
                             key="job.queued:" + job_id)
        return len(jobs)
