"""Durable task queue with leases, retries, and idempotency."""
import time
import uuid
from .database import Database
from .events import EventJournal, encode, decode

ALLOWED_KINDS = frozenset({
    "heartbeat", "observe_source", "apply_rules", "experiment",
    "summarize", "index_observation",
})

class JobQueue:
    def __init__(self, db: Database):
        self.db = db
        self.events = EventJournal(db)

    @staticmethod
    def view(row):
        value = dict(row)
        value["payload"] = decode(value["payload"])
        value["result"] = decode(value["result"]) if value["result"] else None
        return value

    def enqueue(self, kind, payload=None, *, priority=0,
                max_attempts=3, available_at=None, key=None):
        if kind not in ALLOWED_KINDS:
            raise ValueError(f"Unsupported task type: {kind}")
        if not isinstance(payload or {}, dict):
            raise ValueError("Payload must be a JSON object")
        if not 1 <= max_attempts <= 30 or not -100 <= priority <= 100:
            raise ValueError("Invalid retry limit or priority")
        stamp = time.time()
        task_id = str(uuid.uuid4())
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                "INSERT OR IGNORE INTO jobs "
                "(id,kind,payload,priority,available_at,max_attempts,"
                "idempotency_key,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (task_id, kind, encode(payload or {}), priority,
                 stamp if available_at is None else available_at,
                 max_attempts, key, stamp, stamp))
            row = conn.execute(
                "SELECT * FROM jobs WHERE id=?" if key is None else
                "SELECT * FROM jobs WHERE idempotency_key=?",
                (task_id,) if key is None else (key,)).fetchone()
            conn.commit()
        self.events.emit("job.queued", {"id": row["id"], "kind": kind},
                         key="job.queued:" + row["id"])
        return self.view(row)

    def claim(self, worker_id, *, lease_seconds=60, now=None):
        if not worker_id or not 5 <= lease_seconds <= 3600:
            raise ValueError("Invalid worker identity or lease")
        stamp = time.time() if now is None else now
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute(
                "SELECT * FROM jobs WHERE "
                "(state='pending' AND available_at<=?) OR "
                "(state='running' AND leased_until<=?) "
                "ORDER BY priority DESC,available_at ASC LIMIT 50",
                (stamp, stamp)).fetchall()
            selected = None
            for candidate in rows:
                if candidate["attempts"] >= candidate["max_attempts"]:
                    conn.execute(
                        "UPDATE jobs SET state='dead',leased_until=NULL,"
                        "worker_id=NULL,updated_at=?,last_error=? WHERE id=?",
                        (stamp, "Lease expired / retry budget exhausted",
                         candidate["id"]))
                    continue
                conn.execute(
                    "UPDATE jobs SET state='running',worker_id=?,leased_until=?,"
                    "attempts=attempts+1,updated_at=? WHERE id=?",
                    (worker_id, stamp + lease_seconds, stamp, candidate["id"]))
                selected = conn.execute(
                    "SELECT * FROM jobs WHERE id=?", (candidate["id"],)).fetchone()
                break
            conn.commit()
        return self.view(selected) if selected else None

    def finish(self, job_id, worker_id, result=None, *, now=None):
        stamp = time.time() if now is None else now
        with self.db.connect() as conn:
            cur = conn.execute(
                "UPDATE jobs SET state='done',result=?,completed_at=?,"
                "updated_at=?,leased_until=NULL,worker_id=NULL "
                "WHERE id=? AND state='running' AND worker_id=? "
                "AND leased_until>?",
                (encode(result or {}), stamp, stamp, job_id, worker_id, stamp))
        if cur.rowcount:
            self.events.emit("job.succeeded", {"id": job_id},
                             key="job.succeeded:" + job_id)
        return bool(cur.rowcount)

    def fail(self, job_id, worker_id, error, *, now=None):
        stamp = time.time() if now is None else now
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT * FROM jobs WHERE id=? AND state='running' "
                "AND worker_id=? AND leased_until>?",
                (job_id, worker_id, stamp)).fetchone()
            if row is None:
                conn.rollback()
                return False
            dead = row["attempts"] >= row["max_attempts"]
            backoff = min(3600, 2 ** min(10, row["attempts"]))
            conn.execute(
                "UPDATE jobs SET state=?,available_at=?,worker_id=NULL,"
                "leased_until=NULL,last_error=?,updated_at=? WHERE id=?",
                ("dead" if dead else "pending", stamp + backoff,
                 error[:1500], stamp, job_id))
            conn.commit()
        self.events.emit("job.failed", {"id": job_id, "dead": dead,
                         "attempts": row["attempts"], "error": error[:500]})
        return True

    def renew(self, job_id, worker_id, *, lease_seconds=60):
        if not 5 <= lease_seconds <= 3600:
            raise ValueError("Invalid lease")
        stamp = time.time()
        with self.db.connect() as conn:
            cur = conn.execute(
                "UPDATE jobs SET leased_until=?,updated_at=? "
                "WHERE id=? AND state='running' AND worker_id=? "
                "AND leased_until>?",
                (stamp + lease_seconds, stamp, job_id, worker_id, stamp))
        return bool(cur.rowcount)

    def get(self, job_id):
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        return self.view(row) if row else None

    def list(self, *, state=None, limit=50):
        if state is not None and state not in {"pending","running","done","dead"}:
            raise ValueError("Invalid job state")
        limit = max(1, min(200, limit))
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE state=? ORDER BY created_at DESC LIMIT ?"
                if state else "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?",
                (state, limit) if state else (limit,)).fetchall()
        return [self.view(row) for row in rows]

    def counts(self):
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT state,COUNT(*) n FROM jobs GROUP BY state").fetchall()
        counts = {state: 0 for state in ("pending","running","done","dead")}
        counts.update({row["state"]: int(row["n"]) for row in rows})
        return counts
