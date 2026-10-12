"""Persistent ELDRITCH identity independent of machine or process."""
import uuid
from .database import Database
from .events import EventJournal

def ensure_identity(db: Database):
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT value FROM meta WHERE key='entity_id'").fetchone()
        if row is None:
            entity_id = "eldritch-" + str(uuid.uuid4())
            conn.execute("INSERT INTO meta(key,value) VALUES('entity_id',?)", (entity_id,))
        else:
            entity_id = str(row["value"])
        conn.commit()
    EventJournal(db).emit("entity.initialized", {"entity_id": entity_id},
                          key="entity.initialized")
    return entity_id

def get_identity(db: Database):
    with db.connect() as conn:
        row = conn.execute("SELECT value FROM meta WHERE key='entity_id'").fetchone()
        return str(row["value"]) if row else None
