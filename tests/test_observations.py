"""Opt-in source observation, safe URL policy, deterministic parsing."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from eldritch.database import Database
from eldritch.observations import ObservationStore, observe_source, parse_feed
from eldritch.sources import SourceRegistry, validate_url
from eldritch.policies import Rulebook
from eldritch.graph import GraphStore
from eldritch.jobs import JobQueue

RSS = b"""<?xml version="1.0"?>
<rss version="2.0"><channel><title>Example</title><item>
<title>New Orbital Research</title><link>https://example.org/article/1</link>
<guid>article-1</guid><description>Research result</description>
</item></channel></rss>"""

class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Database(Path(self.tmp.name) / "source.sqlite3")
        self.db.initialize()
        self.sources = SourceRegistry(self.db)
        with patch("eldritch.sources.validate_url", return_value=("example.org", "/rss")):
            self.source = self.sources.add(
                "Test Feed", "https://example.org/rss", enabled=True)

    def test_parse_feed_formats(self):
        self.assertEqual(list(parse_feed(RSS, "rss"))[0]["guid"], "article-1")
        feed = b'{"items":[{"id":"one","title":"Discovery","url":"https://example.org/1"}]}'
        self.assertEqual(list(parse_feed(feed, "json"))[0]["title"], "Discovery")
        atom = (b'<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
                b'<id>hello</id><title>World</title>'
                b'<link href="https://example.org/a"/></entry></feed>')
        self.assertEqual(list(parse_feed(atom, "rss"))[0]["guid"], "hello")

    def test_dedup_and_graph_index(self):
        first = observe_source(self.db, self.source["id"], fetcher=lambda _: RSS)
        second = observe_source(self.db, self.source["id"], fetcher=lambda _: RSS)
        self.assertEqual(first["new"], 1)
        self.assertEqual(second["new"], 0)
        item = ObservationStore(self.db).list()[0]
        self.assertEqual(item["title"], "New Orbital Research")
        self.assertGreater(GraphStore(self.db).index(item["id"])["new_edges"], 0)
        self.assertEqual(GraphStore(self.db).index(item["id"])["new_edges"], 0)

    def test_default_rule_projects_observations(self):
        Rulebook(self.db).add(
            "index", "observation.created", "index_observation")
        observe_source(self.db, self.source["id"], fetcher=lambda _: RSS)
        self.assertEqual(Rulebook(self.db).tick(), 1)
        self.assertEqual(Rulebook(self.db).tick(), 0)
        job = JobQueue(self.db).list()[0]
        self.assertEqual(job["kind"], "index_observation")

    def test_reject_dangerous_source(self):
        for url in ("http://example.org", "https://127.0.0.1",
                    "https://localhost/data", "file:///etc/passwd"):
            with self.assertRaises(ValueError):
                validate_url(url)

    def test_reject_xml_entities(self):
        with self.assertRaises(ValueError):
            list(parse_feed(b'<!DOCTYPE rss [<!ENTITY x "boom">]><rss/>', "rss"))

if __name__ == "__main__":
    unittest.main()
