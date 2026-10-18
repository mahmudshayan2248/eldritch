// Read-only aggregations and correlation over validated offline event streams.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone, text,
} from "./primitives.mjs";
import { normalizeLog, filterEvents, replayTasks } from "./event-log.mjs";
import { quantile, summarize } from "./statistics.mjs";

export function timeline(log, options = {}) {
  const stream = normalizeLog(log);
  object(options);
  const rows = filterEvents(stream, options);
  return rows.map(event => ({
    id: event.id, kind: event.kind,
    at: event.at, sequence: event.sequence,
    correlationId: event.metadata?.correlationId ?? null,
  }));
}
export function correlate(log) {
  const stream = normalizeLog(log);
  const groups = new Map();
  for (const event of stream.events) {
    const id = event.metadata?.correlationId;
    if (typeof id !== "string" || !id.length) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(event);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([correlationId, events]) => ({
      correlationId,
      count: events.length,
      first: events[0].at,
      last: events.at(-1).at,
      durationMs: events.at(-1).at - events[0].at,
      kinds: events.map(event => event.kind),
      sequences: events.map(event => event.sequence),
    }));
}
export function latencyBetween(log, fromKind, toKind) {
  const source = normalizeLog(log);
  text(fromKind, 128);
  text(toKind, 128);
  const outstanding = new Map();
  const measurements = [];
  for (const event of source.events) {
    const group = event.metadata?.correlationId;
    if (typeof group !== "string") continue;
    if (event.kind === fromKind) {
      if (!outstanding.has(group)) outstanding.set(group, []);
      outstanding.get(group).push(event.at);
    } else if (event.kind === toKind &&
      outstanding.get(group)?.length) {
      const start = outstanding.get(group).shift();
      measurements.push({ correlationId: group,
        from: start, to: event.at,
        durationMs: Math.max(0, event.at - start) });
    }
  }
  return {
    count: measurements.length,
    observations: measurements,
    durations: summarize(measurements.map(row => row.durationMs)),
  };
}
export function transitions(log) {
  const source = normalizeLog(log);
  const matrix = new Map();
  for (let i = 1; i < source.events.length; i++) {
    const before = source.events[i - 1].kind;
    const after = source.events[i].kind;
    const key = before + "->" + after;
    matrix.set(key, (matrix.get(key) ?? 0) + 1);
  }
  return [...matrix].sort((a, b) => b[1] - a[1] ||
    a[0].localeCompare(b[0])).map(([transition, count]) =>
    ({ transition, count }));
}
export function eventRates(log, quantum = 60_000) {
  const source = normalizeLog(log);
  const step = integer(quantum, 1_000, 86_400_000);
  const counts = new Map();
  for (const event of source.events) {
    const time = Math.floor(event.at / step) * step;
    if (!counts.has(time)) counts.set(time, new Map());
    const bucket = counts.get(time);
    bucket.set(event.kind, (bucket.get(event.kind) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a - b)
    .map(([at, kinds]) => ({
      start: at, end: at + step,
      total: [...kinds.values()].reduce((a, b) => a + b, 0),
      kinds: Object.fromEntries([...kinds].sort(([a], [b]) =>
        a.localeCompare(b))),
    }));
}
export function anomalyIndicators(log) {
  const source = normalizeLog(log);
  const replay = replayTasks(source);
  const failed = source.events.filter(event =>
    event.kind === "task-failed");
  const done = source.events.filter(event =>
    event.kind === "task-finished");
  const starts = source.events.filter(event =>
    event.kind === "task-claimed");
  const count = starts.length;
  const failureRatio = count ? failed.length / count : 0;
  const completedRatio = count ? done.length / count : 0;
  const warnings = [];
  if (failureRatio > 0.2) {
    warnings.push({ code: "high-failure-rate", count: failed.length });
  }
  if (replay.warnings.length) {
    warnings.push({ code: "invalid-task-history",
      count: replay.warnings.length });
  }
  if (count && !done.length && !failed.length) {
    warnings.push({ code: "unfinished-claims", count });
  }
  return {
    claims: count, failures: failed.length,
    completions: done.length,
    failureRatio, completedRatio,
    replayWarnings: replay.warnings,
    warnings,
  };
}
export function countByWorker(log) {
  const source = normalizeLog(log);
  const map = new Map();
  for (const event of source.events) {
    const id = event.metadata?.workerId;
    if (typeof id !== "string" || !/^[a-z][a-z0-9_.-]*$/.test(id)) continue;
    if (!map.has(id)) {
      map.set(id, { workerId: id, claims: 0,
        completions: 0, failures: 0, heartbeats: 0 });
    }
    const row = map.get(id);
    if (event.kind === "task-claimed") row.claims++;
    if (event.kind === "task-finished") row.completions++;
    if (event.kind === "task-failed") row.failures++;
    if (event.kind === "worker-online") row.heartbeats++;
  }
  return [...map.values()].sort((a, b) =>
    a.workerId.localeCompare(b.workerId));
}
export function taskSankey(log) {
  const replay = replayTasks(log);
  const counts = new Map();
  for (const task of replay.tasks) {
    counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
  }
  return {
    total: replay.tasks.length,
    statuses: Object.fromEntries([...counts].sort(([a], [b]) =>
      a.localeCompare(b))),
    issues: replay.warnings.length,
  };
}
export function eventEntropy(log) {
  const source = normalizeLog(log);
  const counts = new Map();
  for (const event of source.events) {
    counts.set(event.kind, (counts.get(event.kind) ?? 0) + 1);
  }
  const n = source.events.length;
  if (!n) return 0;
  return -[...counts.values()].reduce((acc, count) => {
    const p = count / n;
    return acc + p * Math.log2(p);
  }, 0);
}
export function retentionPreview(log, until, minimumRetained = 0) {
  const source = normalizeLog(log);
  const cutoff = integer(until, 0, Number.MAX_SAFE_INTEGER);
  const minimum = integer(minimumRetained, 0, 2048);
  const candidates = source.events.filter(event => event.at < cutoff);
  const maximumRemoval = Math.max(0, source.events.length - minimum);
  const removable = candidates.slice(0, maximumRemoval);
  return {
    readOnly: true,
    eligible: removable.length,
    retained: source.events.length - removable.length,
    earliestRetained: source.events[removable.length]?.at ?? null,
    throughSequence: removable.at(-1)?.sequence ?? 0,
    lastRemovedHash: removable.at(-1)?.hash ?? null,
    physicallyDeleted: false,
  };
}
export function findSilentWorkers(log, now, thresholdMs = 90_000) {
  const source = normalizeLog(log);
  integer(now, 0, Number.MAX_SAFE_INTEGER);
  const limit = integer(thresholdMs, 1000, 86_400_000);
  const last = new Map();
  for (const event of source.events) {
    const id = event.metadata?.workerId;
    if (typeof id !== "string") continue;
    if (event.kind === "worker-online") last.set(id, event.at);
  }
  return [...last].filter(([id, at]) => now - at >= limit)
    .map(([workerId, at]) => ({
      workerId, lastOnlineAt: at, ageMs: Math.max(0, now - at),
    })).sort((a, b) => b.ageMs - a.ageMs ||
      a.workerId.localeCompare(b.workerId));
}
export function projectionFingerprint(log) {
  const normalized = normalizeLog(log);
  const stats = {
    stream: normalized.stream,
    head: normalized.head,
    tasks: replayTasks(normalized),
    workers: countByWorker(normalized),
    entropy: eventEntropy(normalized),
  };
  return { ...stats, fingerprint: digest(stats) };
}
export function compareProjections(first, second) {
  const a = projectionFingerprint(first);
  const b = projectionFingerprint(second);
  return { identical: a.fingerprint === b.fingerprint,
    first: a.fingerprint, second: b.fingerprint,
    taskDelta: b.tasks.tasks.length - a.tasks.tasks.length,
    workerDelta: b.workers.length - a.workers.length };
}
