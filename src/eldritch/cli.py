"""Operational CLI for local development and cron-style execution."""
from __future__ import annotations
import argparse
import json
import logging
import sys
from datetime import datetime, timezone
from .config import Settings
from .worker import Runtime
from .api import serve

def display(value):
    print(json.dumps(value, indent=2, ensure_ascii=False, default=str))

def make_parser():
    parser = argparse.ArgumentParser(
        prog="eldritch",
        description="ELDRITCH Genesis — persistent code-first digital entity")
    parser.add_argument("--data-dir", help="Persistent state directory")
    parser.add_argument("--verbose", action="store_true")
    commands = parser.add_subparsers(dest="command", required=True)
    for cmd in ("init", "status", "serve", "verify", "graph", "observations"):
        commands.add_parser(cmd)
    p = commands.add_parser("tick", help="Execute bounded scheduled work and exit")
    p.add_argument("--max-jobs", type=int, default=10)
    p.add_argument("--max-seconds", type=float, default=25)
    commands.add_parser("run", help="Keep processing until Ctrl+C")
    p = commands.add_parser("backup")
    p.add_argument("destination")
    p = commands.add_parser("events")
    p.add_argument("--after", type=int, default=0)
    p.add_argument("--limit", type=int, default=50)
    p = commands.add_parser("jobs")
    p.add_argument("action", choices=("list", "add"))
    p.add_argument("kind", nargs="?")
    p.add_argument("--payload", default="{}")
    p.add_argument("--key")
    p.add_argument("--state", choices=("pending", "running", "done", "dead"))
    p.add_argument("--limit", type=int, default=50)
    p = commands.add_parser("sources")
    p.add_argument("action", choices=("list", "add", "enable", "disable", "poll"))
    p.add_argument("name_or_id", nargs="?")
    p.add_argument("url", nargs="?")
    p.add_argument("--format", choices=("rss", "json"), default="rss")
    p.add_argument("--interval", type=int, default=900)
    p.add_argument("--enable", action="store_true")
    p = commands.add_parser("rules")
    p.add_argument("action", choices=("list", "add", "enable", "disable", "tick"))
    p.add_argument("name", nargs="?")
    p.add_argument("event_kind", nargs="?")
    p.add_argument("job_kind", nargs="?")
    p = commands.add_parser("schedules")
    p.add_argument("action", choices=("list", "add", "enable", "disable"))
    p.add_argument("name", nargs="?")
    p.add_argument("job_kind", nargs="?")
    p.add_argument("--interval", type=int, default=60)
    p = commands.add_parser("experiments")
    p.add_argument("action", choices=("list", "run"))
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--generations", type=int, default=30)
    p.add_argument("--population", type=int, default=24)
    p.add_argument("--dimensions", type=int, default=3)
    return parser

def _required(value, label):
    if value is None:
        raise ValueError(f"Missing required argument: {label}")
    return value

def execute(args, runtime):
    cmd = args.command
    if cmd == "init":
        runtime.install_defaults()
        return {"initialized": True, **runtime.status()}
    if cmd == "status":
        return runtime.status()
    if cmd == "verify":
        return {"integrity_check": runtime.db.check()}
    if cmd == "tick":
        return runtime.tick(max_jobs=args.max_jobs, max_seconds=args.max_seconds)
    if cmd == "run":
        runtime.install_defaults()
        runtime.loop()
        return {"stopped": True}
    if cmd == "serve":
        serve(runtime)
        return {"stopped": True}
    if cmd == "backup":
        target = runtime.db.snapshot(args.destination)
        return {"backup": str(target), "integrity_check": runtime.db.check()}
    if cmd == "events":
        return runtime.journal.list(after=args.after, limit=args.limit)
    if cmd == "jobs":
        if args.action == "list":
            return runtime.jobs.list(state=args.state, limit=args.limit)
        return runtime.jobs.enqueue(
            _required(args.kind, "kind"), json.loads(args.payload),
            key=args.key)
    if cmd == "sources":
        if args.action == "list":
            return runtime.sources.list()
        if args.action == "add":
            return runtime.sources.add(
                _required(args.name_or_id, "name"),
                _required(args.url, "url"), format=args.format,
                interval_seconds=args.interval, enabled=args.enable)
        if args.action in ("enable", "disable"):
            return {"updated": runtime.sources.set_enabled(
                _required(args.name_or_id, "source ID"),
                args.action == "enable")}
        source_id = _required(args.name_or_id, "source ID")
        source = runtime.sources.get(source_id)
        if not source or not source["enabled"]:
            raise ValueError("Source not found or not enabled")
        return runtime.jobs.enqueue(
            "observe_source", {"source_id": source_id})
    if cmd == "rules":
        if args.action == "list":
            return runtime.rules.list()
        if args.action == "tick":
            return {"rules_fired": runtime.rules.tick()}
        name = _required(args.name, "rule name")
        if args.action == "add":
            return {"created": runtime.rules.add(
                name, _required(args.event_kind, "event kind"),
                _required(args.job_kind, "job kind"))}
        return {"updated": runtime.rules.set_enabled(
            name, args.action == "enable")}
    if cmd == "schedules":
        if args.action == "list":
            return runtime.scheduler.list()
        name = _required(args.name, "schedule name")
        if args.action == "add":
            return runtime.scheduler.add(
                name, _required(args.job_kind, "job kind"),
                interval_seconds=args.interval)
        return {"updated": runtime.scheduler.set_enabled(
            name, args.action == "enable")}
    if cmd == "experiments":
        if args.action == "list":
            return runtime.lab.list()
        return runtime.lab.run(
            seed=args.seed, generations=args.generations,
            population=args.population, dimensions=args.dimensions)
    if cmd == "graph":
        return {"counts": runtime.graph.counts(), "top": runtime.graph.top()}
    if cmd == "observations":
        return runtime.observations.list()
    raise ValueError("Unknown command")

def main(argv=None):
    parser = make_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        runtime = Runtime(Settings.from_env(data_dir=args.data_dir))
        display(execute(args, runtime))
        return 0
    except (ValueError, OSError) as exc:
        print(f"ELDRITCH error: {exc}", file=sys.stderr)
        return 2

if __name__ == "__main__":
    raise SystemExit(main())
