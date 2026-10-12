"""Persistence and identity regression tests."""
import tempfile
import unittest
from pathlib import Path
from eldritch.database import Database
from eldritch.events import EventJournal
from eldritch.identity import ensure_identity, get_identity

class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Database(Path(self.tmp.name) / "data" / "eldritch.sqlite3")
        self.db.initialize()

    def test_identity_survives_restart(self):
        first = ensure_identity(self.db)
        second = ensure_identity(Database(self.db.path))
        self.assertEqual(first, second)
        self.assertEqual(get_identity(self.db), first)
        self.assertEqual(EventJournal(self.db).count(), 1)

    def test_event_dedup_and_order(self):
        journal = EventJournal(self.db)
        one = journal.emit("unit.test", {"value": 1}, key="constant")
        two = journal.emit("unit.test", {"value": 999}, key="constant")
        three = journal.emit("unit.other", {"value": 2})
        self.assertEqual(one["seq"], two["seq"])
        self.assertEqual(two["payload"], {"value": 1})
        self.assertEqual(journal.count(), 2)
        self.assertEqual([x["seq"] for x in journal.list()],
                         [one["seq"], three["seq"]])

    def test_backup_restores_consistent_state(self):
        ensure_identity(self.db)
        EventJournal(self.db).emit("unit.state", {"ready": True})
        backup = self.db.snapshot(Path(self.tmp.name) / "backup.sqlite3")
        restored = Database(backup)
        self.assertEqual(restored.check(), "ok")
        self.assertEqual(get_identity(restored), get_identity(self.db))
        self.assertEqual(EventJournal(restored).count(), 2)

    def test_integrity_check(self):
        self.assertEqual(self.db.check(), "ok")

if __name__ == "__main__":
    unittest.main()
