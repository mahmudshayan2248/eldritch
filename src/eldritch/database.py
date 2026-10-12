"""SQLite-backed durable state. Every operation uses an independent connection."""
from __future__ import annotations
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
 created_at REAL NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
 payload TEXT NOT NULL, event_key TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind, seq);

CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending'
 CHECK(state IN ('pending', 'running', 'done', 'dead')),
 priority INTEGER NOT NULL DEFAULT 0, available_at REAL NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
 leased_until REAL, worker_id TEXT, idempotency_key TEXT UNIQUE,
 created_at REAL NOT NULL, updated_at REAL NOT NULL,
 completed_at REAL, result TEXT, last_error TEXT);
CREATE INDEX IF NOT EXISTS idx_jobs_ready
 ON jobs(state, available_at, priority DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_leases ON jobs(state, leased_until);

CREATE TABLE IF NOT EXISTS schedules (
 id TEXT PRIMARY KEY, job_kind TEXT NOT NULL, payload TEXT NOT NULL,
 interval_seconds INTEGER NOT NULL CHECK(interval_seconds >= 5),
 next_due REAL NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
 CHECK(enabled IN (0, 1)), created_at REAL NOT NULL);

CREATE TABLE IF NOT EXISTS sources (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
 format TEXT NOT NULL CHECK(format IN ('rss', 'json')),
 interval_seconds INTEGER NOT NULL CHECK(interval_seconds >= 60),
 next_due REAL NOT NULL, enabled INTEGER NOT NULL DEFAULT 0
 CHECK(enabled IN (0, 1)), created_at REAL NOT NULL,
 last_checked REAL, last_status TEXT);
CREATE INDEX IF NOT EXISTS idx_sources_due ON sources(enabled, next_due);

CREATE TABLE IF NOT EXISTS observations (
 id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
 digest TEXT NOT NULL, created_at REAL NOT NULL, title TEXT NOT NULL,
 target_url TEXT, content TEXT NOT NULL, UNIQUE(source_id, digest));
CREATE INDEX IF NOT EXISTS idx_observations_source
 ON observations(source_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rules (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
 event_kind TEXT NOT NULL, job_kind TEXT NOT NULL,
 job_payload TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
 CHECK(enabled IN (0, 1)));
CREATE TABLE IF NOT EXISTS rule_firings (
 rule_id TEXT NOT NULL REFERENCES rules(id),
 event_seq INTEGER NOT NULL REFERENCES events(seq),
 created_at REAL NOT NULL, PRIMARY KEY (rule_id, event_seq));

CREATE TABLE IF NOT EXISTS graph_nodes (
 id TEXT PRIMARY KEY, node_type TEXT NOT NULL,
 label TEXT NOT NULL, created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS graph_edges (
 source_id TEXT NOT NULL REFERENCES graph_nodes(id),
 target_id TEXT NOT NULL REFERENCES graph_nodes(id),
 relation TEXT NOT NULL, evidence_id TEXT NOT NULL,
 created_at REAL NOT NULL, PRIMARY KEY
 (source_id, target_id, relation, evidence_id));

CREATE TABLE IF NOT EXISTS experiments (
 id TEXT PRIMARY KEY, started_at REAL NOT NULL,
 seed INTEGER NOT NULL, generations INTEGER NOT NULL,
 population INTEGER NOT NULL, best_score REAL NOT NULL,
 best_genome TEXT NOT NULL, trace TEXT NOT NULL);
"""

class Database:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path).expanduser().resolve()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.path), timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 15000")
        conn.execute("PRAGMA journal_mode = WAL")
        try:
            yield conn
        finally:
            conn.close()

    def initialize(self) -> None:
        with self.connect() as conn:
            conn.executescript(SCHEMA)
            conn.execute(
                "INSERT OR IGNORE INTO meta(key,value) VALUES('schema_version','1')")

    def check(self) -> str:
        with self.connect() as conn:
            return str(conn.execute("PRAGMA integrity_check").fetchone()[0])

    def snapshot(self, destination: str | Path) -> Path:
        """Consistent online backup that includes write-ahead log changes."""
        target = Path(destination).expanduser().resolve()
        if target == self.path:
            raise ValueError("Backup destination must differ from the database")
        target.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as source:
            with sqlite3.connect(str(target)) as backup:
                source.backup(backup)
        return target
