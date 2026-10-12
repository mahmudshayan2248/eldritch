"""Deterministic, provenance-linked knowledge graph projections."""
import hashlib
import json
import re
import time
from urllib.parse import urlsplit
from .database import Database
from .events import EventJournal

STOPWORDS = frozenset(
    "about after against between could every from have into other over "
    "some that their there these this those under where which while with "
    "your would".split()
)

def node_id(kind, value):
    return hashlib.sha256(f"{kind}:{value}".encode()).hexdigest()[:32]

class GraphStore:
    def __init__(self, db: Database):
        self.db = db

    def index(self, observation_id):
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM observations WHERE id=?", (observation_id,)).fetchone()
            if row is None:
                raise ValueError("Unknown observation")
            source = conn.execute(
                "SELECT * FROM sources WHERE id=?", (row["source_id"],)).fetchone()
            data = json.loads(row["content"])
        title = str(row["title"])[:500]
        hostname = urlsplit(str(row["target_url"] or "")).hostname
        if hostname:
            hostname = hostname.lower()
        tokens = [
            t for t in dict.fromkeys(re.findall(r"[a-zA-Z]{4,30}", title.lower()))
            if t not in STOPWORDS
        ][:8]
        nodes = [("source", str(source["name"]))]
        if hostname:
            nodes.append(("domain", hostname))
        nodes.extend(("term", word) for word in tokens)
        anchor = node_id("source", str(source["name"]))
        stamp = time.time()
        created_edges = 0
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            for kind, label in nodes:
                ident = node_id(kind, label)
                conn.execute(
                    "INSERT OR IGNORE INTO graph_nodes"
                    "(id,node_type,label,created_at) VALUES(?,?,?,?)",
                    (ident, kind, label, stamp))
                if ident == anchor:
                    continue
                relation = "mentions-domain" if kind == "domain" else "mentions-term"
                cursor = conn.execute(
                    "INSERT OR IGNORE INTO graph_edges"
                    "(source_id,target_id,relation,evidence_id,created_at)"
                    "VALUES(?,?,?,?,?)",
                    (anchor, ident, relation, observation_id, stamp))
                created_edges += int(cursor.rowcount > 0)
            conn.commit()
        if created_edges:
            EventJournal(self.db).emit(
                "graph.updated", {"observation_id": observation_id,
                                  "new_edges": created_edges},
                key="graph.updated:" + observation_id)
        return {"observation_id": observation_id, "new_edges": created_edges}

    def counts(self):
        with self.db.connect() as conn:
            return {
                "nodes": conn.execute("SELECT COUNT(*) FROM graph_nodes").fetchone()[0],
                "edges": conn.execute("SELECT COUNT(*) FROM graph_edges").fetchone()[0],
            }

    def top(self, *, limit=20):
        with self.db.connect() as conn:
            rows = conn.execute(
                """SELECT n.node_type,n.label,COUNT(e.evidence_id) AS mentions
                FROM graph_nodes n JOIN graph_edges e ON e.target_id=n.id
                GROUP BY n.id ORDER BY mentions DESC,n.label ASC LIMIT ?""",
                (max(1, min(100, limit)),)).fetchall()
        return [dict(row) for row in rows]
