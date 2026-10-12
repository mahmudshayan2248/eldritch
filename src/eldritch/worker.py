"""Execution orchestrator. No LLM, shell execution, or dynamic code imports."""
import logging
import os
import socket
import time
import uuid
from .config import Settings
from .database import Database
from .events import EventJournal
from .experiments import ExperimentLab
from .graph import GraphStore
from .identity import ensure_identity
from .jobs import JobQueue
from .observations import ObservationStore, observe_source
from .policies import Rulebook
from .scheduler import Scheduler
from .sources import SourceRegistry, fetch_public_https

logger = logging.getLogger("eldritch.worker")

class Runtime:
    def __init__(self, settings: Settings, *, fetcher=None):
        self.settings = settings
        self.db = Database(settings.database_path)
        self.db.initialize()
        self.entity_id = ensure_identity(self.db)
        self.journal = EventJournal(self.db)
        self.jobs = JobQueue(self.db)
        self.scheduler = Scheduler(self.db)
        self.sources = SourceRegistry(self.db)
        self.rules = Rulebook(self.db)
        self.graph = GraphStore(self.db)
        self.observations = ObservationStore(self.db)
        self.lab = ExperimentLab(self.db)
        self.worker_id = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"
        self.fetcher = fetcher or (lambda url: fetch_public_https(
            url, max_bytes=settings.fetch_limit_bytes,
            timeout=settings.request_timeout))

    def install_defaults(self):
        self.scheduler.add("genesis.heartbeat", "heartbeat", interval_seconds=60)
        self.scheduler.add("genesis.apply_rules", "apply_rules", interval_seconds=10)
        try:
            self.rules.add("index.new.observations", "observation.created",
                           "index_observation")
        except Exception as exc:
            # Idempotent repeated initialization; report unexpected errors.
            if "UNIQUE constraint failed" not in str(exc):
                raise

    def status(self):
        return {
            "entity_id": self.entity_id,
            "version": "0.1.0",
            "database_integrity": self.db.check(),
            "event_count": self.journal.count(),
            "observation_count": self.observations.count(),
            "jobs": self.jobs.counts(),
            "graph": self.graph.counts(),
            "sources": len(self.sources.list()),
            "worker_id": self.worker_id,
        }

    def dispatch(self, job):
        kind, payload = job["kind"], job["payload"]
        if kind == "heartbeat":
            self.journal.emit("entity.heartbeat", {
                "entity_id": self.entity_id, "worker": self.worker_id})
            return {"ok": True}
        if kind == "observe_source":
            return observe_source(self.db, payload["source_id"],
                                  fetcher=self.fetcher)
        if kind == "apply_rules":
            return {"rules_fired": self.rules.tick()}
        if kind == "experiment":
            allowed = ("seed", "generations", "population", "dimensions")
            params = {key: payload[key] for key in allowed if key in payload}
            return self.lab.run(**params)
        if kind == "index_observation":
            item_id = payload.get("observation_id") or (
                payload.get("event_payload") or {}).get("id")
            if not item_id:
                raise ValueError("Index job requires an observation ID")
            return self.graph.index(item_id)
        if kind == "summarize":
            return {"events": self.journal.count(),
                    "observations": self.observations.count(),
                    "graph": self.graph.counts()}
        raise ValueError("Unsupported job kind")

    def work_once(self):
        job = self.jobs.claim(self.worker_id, lease_seconds=120)
        if not job:
            return None
        started = time.monotonic()
        try:
            result = self.dispatch(job)
            succeeded = self.jobs.finish(job["id"], self.worker_id, result)
            if not succeeded:
                logger.warning("Could not finish expired/changed lease: %s", job["id"])
            return {"id": job["id"], "kind": job["kind"],
                    "success": succeeded, "seconds": time.monotonic() - started}
        except Exception as exc:
            logger.exception("Job failed: %s", job["id"])
            self.jobs.fail(job["id"], self.worker_id, str(exc))
            return {"id": job["id"], "kind": job["kind"],
                    "success": False, "error": str(exc)[:300]}

    def tick(self, *, max_jobs=10, max_seconds=25):
        if max_jobs < 0 or max_seconds <= 0:
            raise ValueError("Invalid execution budget")
        deadline = time.monotonic() + max_seconds
        scheduled = self.scheduler.tick()
        sources = self.sources.tick()
        rules = self.rules.tick()
        completed = []
        while len(completed) < max_jobs and time.monotonic() < deadline:
            outcome = self.work_once()
            if outcome is None:
                break
            completed.append(outcome)
        return {"scheduled": scheduled, "source_jobs": sources,
                "rules": rules, "processed": completed}

    def loop(self):
        logger.info("ELDRITCH Genesis loop active: %s", self.entity_id)
        try:
            while True:
                self.tick(max_jobs=10, max_seconds=25)
                time.sleep(self.settings.poll_seconds)
        except KeyboardInterrupt:
            logger.info("ELDRITCH stopped by operator")
