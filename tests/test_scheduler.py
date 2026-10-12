"""Scheduler persists due times and coalesces missed periods."""
import tempfile
import unittest
from pathlib import Path
from eldritch.database import Database
from eldritch.jobs import JobQueue
from eldritch.scheduler import Scheduler

class ScheduleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Database(Path(self.tmp.name) / "jobs.sqlite3")
        self.db.initialize()
        self.scheduler = Scheduler(self.db)
        self.jobs = JobQueue(self.db)

    def test_idempotent_initialization_and_due_slots(self):
        self.scheduler.add("clock", "heartbeat", interval_seconds=10, start_at=100)
        self.scheduler.add("clock", "heartbeat", interval_seconds=10, start_at=100)
        self.assertEqual(len(self.scheduler.list()), 1)
        self.assertEqual(self.scheduler.tick(now=99), 0)
        self.assertEqual(self.scheduler.tick(now=100), 1)
        self.assertEqual(self.scheduler.tick(now=100), 0)
        self.assertEqual(self.scheduler.tick(now=145), 1)
        self.assertEqual(len(self.jobs.list()), 2)
        self.assertEqual(self.scheduler.get("clock")["next_due"], 150)

    def test_pause_resume(self):
        self.scheduler.add("clock", "heartbeat", interval_seconds=5, start_at=100)
        self.assertTrue(self.scheduler.set_enabled("clock", False))
        self.assertEqual(self.scheduler.tick(now=200), 0)
        self.assertTrue(self.scheduler.set_enabled("clock", True))
        self.assertEqual(self.scheduler.tick(now=200), 1)

    def test_unsupported_kind(self):
        with self.assertRaises(ValueError):
            self.scheduler.add("unsafe", "shell", interval_seconds=5)

if __name__ == "__main__":
    unittest.main()
