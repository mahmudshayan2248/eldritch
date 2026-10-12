"""Durable queue, lease expiry, retry limits, and idempotency."""
import tempfile
import time
import unittest
from pathlib import Path
from eldritch.database import Database
from eldritch.jobs import JobQueue

class JobTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        db = Database(Path(self.tmp.name) / "test.sqlite3")
        db.initialize()
        self.jobs = JobQueue(db)

    def test_enqueue_deduplicates_key(self):
        first = self.jobs.enqueue("heartbeat", {"a": 1}, key="once")
        again = self.jobs.enqueue("heartbeat", {"a": 2}, key="once")
        self.assertEqual(first["id"], again["id"])
        self.assertEqual(again["payload"], {"a": 1})
        self.assertEqual(self.jobs.counts()["pending"], 1)

    def test_claim_and_finish(self):
        job = self.jobs.enqueue("heartbeat")
        claimed = self.jobs.claim("worker-A")
        self.assertEqual(claimed["id"], job["id"])
        self.assertEqual(claimed["attempts"], 1)
        self.assertIsNone(self.jobs.claim("worker-B"))
        self.assertFalse(self.jobs.finish(job["id"], "worker-B"))
        self.assertTrue(self.jobs.finish(job["id"], "worker-A", {"ok": True}))
        self.assertEqual(self.jobs.get(job["id"])["state"], "done")
        self.assertEqual(self.jobs.counts()["done"], 1)

    def test_retry_then_dead(self):
        now = time.time()
        job = self.jobs.enqueue("heartbeat", max_attempts=2, available_at=now-10)
        first = self.jobs.claim("worker-A", now=now)
        self.assertIsNotNone(first)
        self.assertTrue(self.jobs.fail(job["id"], "worker-A", "temporary", now=now))
        self.assertIsNone(self.jobs.claim("worker-A", now=now+1))
        second = self.jobs.claim("worker-B", now=now+3)
        self.assertEqual(second["attempts"], 2)
        self.assertTrue(self.jobs.fail(job["id"], "worker-B", "again", now=now+3))
        self.assertEqual(self.jobs.get(job["id"])["state"], "dead")

    def test_expired_lease_is_recovered(self):
        now = time.time()
        job = self.jobs.enqueue("heartbeat", available_at=now-10)
        self.jobs.claim("first", now=now, lease_seconds=5)
        recovered = self.jobs.claim("second", now=now+6)
        self.assertEqual(recovered["id"], job["id"])
        self.assertEqual(recovered["attempts"], 2)
        self.assertFalse(self.jobs.finish(job["id"], "first", now=now+6))

    def test_reject_unknown_job(self):
        with self.assertRaises(ValueError):
            self.jobs.enqueue("arbitrary_command", {"code": "print(1)"})

if __name__ == "__main__":
    unittest.main()
