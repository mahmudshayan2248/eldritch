// UTC-only task windows and pure calendaring; never accesses the system scheduler.
import { assert, boundedArray, integer, object, safeClone } from "./primitives.mjs";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WEEK = 604_800_000;
const MAX_TS = 8_640_000_000_000_000;

export function utcTimestamp(value) {
  if (typeof value === "number") return integer(value, 0, MAX_TS, "UTC time");
  assert(typeof value === "string" && value.length <= 64,
    "E_TIME", "Invalid time input");
  assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value),
    "E_TIME", "Only explicit UTC ISO timestamps accepted");
  const parsed = Date.parse(value);
  assert(Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_TS,
    "E_TIME", "Invalid UTC timestamp");
  return parsed;
}
export function utcParts(value) {
  const d = new Date(utcTimestamp(value));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    millisecond: d.getUTCMilliseconds(),
  };
}
export function utcFormat(value) {
  return new Date(utcTimestamp(value)).toISOString();
}
export function isoWeek(value) {
  const date = new Date(utcTimestamp(value));
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + 4 -
    (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const first = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(((date - first) / DAY + 1) / 7);
  return { year, week };
}
export function beginningOf(value, unit) {
  const date = new Date(utcTimestamp(value));
  if (unit === "year") {
    date.setUTCMonth(0, 1);
    date.setUTCHours(0, 0, 0, 0);
  } else if (unit === "quarter") {
    date.setUTCMonth(Math.floor(date.getUTCMonth() / 3) * 3, 1);
    date.setUTCHours(0, 0, 0, 0);
  } else if (unit === "month") {
    date.setUTCDate(1);
    date.setUTCHours(0, 0, 0, 0);
  } else if (unit === "week") {
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    date.setUTCHours(0, 0, 0, 0);
  } else if (unit === "day") {
    date.setUTCHours(0, 0, 0, 0);
  } else if (unit === "hour") {
    date.setUTCMinutes(0, 0, 0);
  } else if (unit === "minute") {
    date.setUTCSeconds(0, 0);
  } else {
    throw Error("Unsupported UTC time granularity");
  }
  return date.getTime();
}
export function endOf(value, unit) {
  return addCalendar(beginningOf(value, unit), unit, 1) - 1;
}
export function addCalendar(value, unit, amount) {
  const now = utcTimestamp(value);
  const n = integer(amount, -10000, 10000, "calendar increment");
  const date = new Date(now);
  if (unit === "year") date.setUTCFullYear(date.getUTCFullYear() + n);
  else if (unit === "quarter") date.setUTCMonth(date.getUTCMonth() + n * 3);
  else if (unit === "month") date.setUTCMonth(date.getUTCMonth() + n);
  else {
    const factor = { week: WEEK, day: DAY, hour: HOUR, minute: MINUTE,
      second: 1000, millisecond: 1 }[unit];
    assert(factor !== undefined, "E_UNIT", "Unsupported calendar unit");
    return utcTimestamp(now + n * factor);
  }
  return utcTimestamp(date.getTime());
}
export function normalizeInterval(value) {
  object(value, "interval");
  const start = utcTimestamp(value.start);
  const end = utcTimestamp(value.end);
  assert(end >= start, "E_INTERVAL", "End before start");
  return { start, end };
}
export function duration(interval) {
  const value = normalizeInterval(interval);
  return value.end - value.start;
}
export function containsTime(interval, timestamp) {
  const { start, end } = normalizeInterval(interval);
  const at = utcTimestamp(timestamp);
  return at >= start && at < end;
}
export function overlapsInterval(a, b) {
  const left = normalizeInterval(a);
  const right = normalizeInterval(b);
  return left.start < right.end && right.start < left.end;
}
export function intersectInterval(a, b) {
  const left = normalizeInterval(a);
  const right = normalizeInterval(b);
  const start = Math.max(left.start, right.start);
  const end = Math.min(left.end, right.end);
  return start < end ? { start, end } : null;
}
export function unionIntervals(intervals) {
  const sorted = boundedArray(intervals, 1024).map(normalizeInterval)
    .filter(row => row.start < row.end)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const result = [];
  for (const interval of sorted) {
    const last = result.at(-1);
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      result.push({ ...interval });
    }
  }
  return result;
}
export function subtractIntervals(base, blocked) {
  const origin = normalizeInterval(base);
  let remaining = [origin];
  for (const restriction of unionIntervals(blocked)) {
    const next = [];
    for (const window of remaining) {
      const overlap = intersectInterval(window, restriction);
      if (!overlap) next.push(window);
      else {
        if (overlap.start > window.start) {
          next.push({ start: window.start, end: overlap.start });
        }
        if (overlap.end < window.end) {
          next.push({ start: overlap.end, end: window.end });
        }
      }
    }
    remaining = next;
  }
  return remaining;
}
export function splitInterval(raw, quantumMs) {
  const interval = normalizeInterval(raw);
  const quantum = integer(quantumMs, 1, DAY, "quantum");
  assert(Math.ceil(duration(interval) / quantum) <= 2048,
    "E_WINDOW", "Too many interval slices");
  const result = [];
  for (let at = interval.start; at < interval.end; at += quantum) {
    result.push({ start: at, end: Math.min(at + quantum, interval.end) });
  }
  return result;
}
export function normalizeRecurrence(value) {
  object(value, "recurrence");
  const frequency = value.frequency;
  assert(["hourly", "daily", "weekly"].includes(frequency), "E_RECURRENCE",
    "Only bounded UTC recurrences supported");
  const interval = integer(value.interval ?? 1, 1, 365, "recurrence step");
  const count = integer(value.count ?? 1, 1, 512, "occurrence count");
  const start = utcTimestamp(value.start);
  const until = value.until === undefined ? null : utcTimestamp(value.until);
  return { frequency, interval, count, start, until };
}
export function expandRecurrence(value) {
  const rule = normalizeRecurrence(value);
  const step = { hourly: HOUR, daily: DAY, weekly: WEEK }[rule.frequency] *
    rule.interval;
  const occurrences = [];
  for (let index = 0; index < rule.count; index++) {
    const timestamp = rule.start + step * index;
    if (rule.until !== null && timestamp > rule.until) break;
    occurrences.push(timestamp);
  }
  return occurrences;
}
export function findAvailableSlot(options) {
  object(options, "availability search");
  const horizon = normalizeInterval(options.horizon);
  const length = integer(options.lengthMs, 1, WEEK, "slot length");
  const blocked = unionIntervals(options.blocked ?? []);
  const candidates = subtractIntervals(horizon, blocked);
  const eligible = candidates.filter(item => duration(item) >= length);
  if (!eligible.length) return { available: false, window: null };
  const preference = options.preference ?? "earliest";
  assert(["earliest", "latest", "longest"].includes(preference),
    "E_PREFERENCE", "Unknown placement preference");
  let selected = eligible[0];
  if (preference === "latest") selected = eligible.at(-1);
  if (preference === "longest") {
    selected = eligible.sort((a, b) => duration(b) - duration(a) ||
      a.start - b.start)[0];
  }
  const start = preference === "latest" ? selected.end - length : selected.start;
  return { available: true, window: { start, end: start + length } };
}
export function deadlineSlack(now, deadline, estimateMs) {
  const at = utcTimestamp(now);
  const due = utcTimestamp(deadline);
  const estimate = integer(estimateMs, 0, WEEK, "estimated duration");
  const remaining = due - at;
  return { remainingMs: remaining,
    estimateMs: estimate, slackMs: remaining - estimate,
    overdue: remaining < 0, feasible: remaining >= estimate };
}
export function bucketTimestamps(timestamps, unit) {
  boundedArray(timestamps, 2048);
  const counts = new Map();
  for (const value of timestamps) {
    const at = beginningOf(value, unit);
    counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a - b)
    .map(([start, count]) => ({ start, count }));
}
export function scheduleConflicts(items) {
  const rows = boundedArray(items, 256).map(item => {
    object(item);
    assert(typeof item.id === "string", "E_SCHEDULE",
      "Schedule entry id required");
    return { id: item.id, ...normalizeInterval(item) };
  }).sort((a, b) => a.start - b.start);
  const conflicts = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[j].start >= rows[i].end) break;
      if (overlapsInterval(rows[i], rows[j])) {
        conflicts.push({ a: rows[i].id, b: rows[j].id });
      }
    }
  }
  return conflicts;
}
