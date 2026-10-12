"""Bounded evolutionary experiments over NUMERIC genomes, never executable code."""
import math
import random
import time
import uuid
from .database import Database
from .events import EventJournal, encode, decode

def rastrigin(values):
    return 10 * len(values) + sum(
        value * value - 10 * math.cos(2 * math.pi * value) for value in values
    )

def evolve(*, seed=42, generations=30, population=24, dimensions=3):
    if not 1 <= generations <= 200 or not 4 <= population <= 100:
        raise ValueError("Experiment exceeds bounded compute budget")
    if not 2 <= dimensions <= 8:
        raise ValueError("Genome dimensions must be between 2 and 8")
    rng = random.Random(seed)
    individuals = [
        [rng.uniform(-5.12, 5.12) for _ in range(dimensions)]
        for _ in range(population)
    ]
    best = None
    best_score = float("inf")
    trace = []
    for generation in range(generations):
        ranking = sorted(
            ((rastrigin(genome), genome) for genome in individuals),
            key=lambda item: item[0])
        if ranking[0][0] < best_score:
            best_score = ranking[0][0]
            best = ranking[0][1].copy()
        trace.append({"generation": generation, "best_score": best_score})
        elite = max(2, population // 5)
        survivors = [g.copy() for _, g in ranking[:elite]]
        individuals = list(survivors)
        sigma = max(0.03, 0.85 * (1 - generation / generations))
        while len(individuals) < population:
            a, b = rng.sample(survivors, 2)
            offspring = [
                max(-5.12, min(5.12, rng.choice((x, y)) + rng.gauss(0, sigma)))
                for x, y in zip(a, b)
            ]
            individuals.append(offspring)
    return {"seed": seed, "generations": generations,
            "population": population, "dimensions": dimensions,
            "best_score": best_score, "best_genome": best, "trace": trace}

class ExperimentLab:
    def __init__(self, db: Database):
        self.db = db

    def run(self, *, seed=42, generations=30, population=24, dimensions=3):
        outcome = evolve(seed=seed, generations=generations,
                         population=population, dimensions=dimensions)
        experiment_id = str(uuid.uuid4())
        with self.db.connect() as conn:
            conn.execute(
                "INSERT INTO experiments"
                "(id,started_at,seed,generations,population,"
                "best_score,best_genome,trace) VALUES(?,?,?,?,?,?,?,?)",
                (experiment_id, time.time(), seed, generations, population,
                 outcome["best_score"], encode(outcome["best_genome"]),
                 encode(outcome["trace"])))
        EventJournal(self.db).emit("experiment.completed", {
            "experiment_id": experiment_id,
            "best_score": outcome["best_score"]},
            key="experiment.completed:" + experiment_id)
        return {"id": experiment_id, **outcome}

    def list(self, *, limit=20):
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM experiments ORDER BY started_at DESC LIMIT ?",
                (max(1, min(100, limit)),)).fetchall()
        return [dict(row) | {"best_genome": decode(row["best_genome"]),
                             "trace": decode(row["trace"])} for row in rows]
