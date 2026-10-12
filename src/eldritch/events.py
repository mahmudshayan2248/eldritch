import json
import time
import uuid
from .database import Database

class EventJournal:
    def __init__(self, db: Database):
        self.db = db

    def count(self):
        with self.db.connect() as conn:
            return conn.execute('SELECT COUNT(*) FROM events').fetchone()[0]
