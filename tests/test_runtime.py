"""End-to-end Genesis runtime smoke tests with no network dependency."""
import tempfile
import unittest
from pathlib import Path
from eldritch.config import Settings
from eldritch.events import EventJournal
from eldritch.worker import Runtime

class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.settings = Settings.from_env(data_dir=Path(self.tmp.name) / "data")
        self.runtime = Runtime(self.settings)

    def test_genesis_initializes_once(self):
        identity = self.runtime.entity_id
        self.runtime.install_defaults()
        again = Runtime(self.settings)
        again.install_defaults()
        self.assertEqual(identity, again.entity_id)
        self.assertEqual(len(again.scheduler.list()), 2)
        self.assertEqual(len(again.rules.list()), 1)
        self.assertEqual(again.db.check(), "ok")

    def test_worker_dispatches_allowlisted_task(self):
        job = self.runtime.jobs.enqueue("heartbeat", key="test-heartbeat")
        result = self.runtime.work_once()
        self.assertEqual(result["id"], job["id"])
        self.assertTrue(result["success"])
        kinds = [e["kind"] for e in EventJournal(self.runtime.db).list()]
        self.assertIn("entity.heartbeat", kinds)

    def test_bounded_tick_is_reentrant(self):
        self.runtime.install_defaults()
        first = self.runtime.tick(max_jobs=5, max_seconds=4)
        second = self.runtime.tick(max_jobs=5, max_seconds=4)
        self.assertGreaterEqual(len(first["processed"]), 1)
        self.assertEqual(second["scheduled"], 0)

if __name__ == "__main__":
    unittest.main()
