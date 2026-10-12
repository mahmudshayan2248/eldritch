"""Reproducible numeric experiments and governed rules."""
import tempfile
import unittest
from pathlib import Path
from eldritch.database import Database
from eldritch.events import EventJournal
from eldritch.experiments import ExperimentLab, evolve
from eldritch.jobs import JobQueue
from eldritch.policies import Rulebook

class SimulationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Database(Path(self.tmp.name) / "lab.sqlite3")
        self.db.initialize()

    def test_same_seed_produces_same_result(self):
        a = evolve(seed=1729, generations=14, population=16)
        b = evolve(seed=1729, generations=14, population=16)
        self.assertEqual(a, b)
        self.assertGreaterEqual(a["best_score"], 0)
        scores = [row["best_score"] for row in a["trace"]]
        self.assertEqual(scores, sorted(scores, reverse=True))

    def test_experiment_persists(self):
        experiment = ExperimentLab(self.db).run(
            seed=11, generations=4, population=8)
        self.assertEqual(ExperimentLab(self.db).list()[0]["id"], experiment["id"])
        self.assertEqual(EventJournal(self.db).list()[-1]["kind"],
                         "experiment.completed")

    def test_compute_budget_is_enforced(self):
        with self.assertRaises(ValueError):
            evolve(population=999999)
        with self.assertRaises(ValueError):
            evolve(dimensions=999)

    def test_rule_runs_once_per_event(self):
        book = Rulebook(self.db)
        book.add("summarize-fail", "job.failed", "summarize")
        EventJournal(self.db).emit("job.failed", {"id": "demo"})
        self.assertEqual(book.tick(), 1)
        self.assertEqual(book.tick(), 0)
        self.assertEqual(JobQueue(self.db).counts()["pending"], 1)

    def test_no_unbounded_rule_actions(self):
        with self.assertRaises(ValueError):
            Rulebook(self.db).add("unsafe", "entity.heartbeat", "experiment")

if __name__ == "__main__":
    unittest.main()
