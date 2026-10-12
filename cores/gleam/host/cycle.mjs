// Bounded, repeatable perception cycle: suitable for short-lived scheduled jobs.
import { dataDirectory, readIdentity, withExclusive } from "./store.mjs";
import { tick, recordSignal } from "./runtime.mjs";
import { reserveDue, markSourceStatus, parseItems, secureFetch } from "./perception.mjs";
import { normalizeObservation, storeRecord, memoryStats } from "./memory.mjs";
import { activeConfig } from "./evolution-control.mjs";
import { assertRunning } from "./resilience-state.mjs";
import * as gleamObservatory from "../build/dev/javascript/eldritch_native/eldritch_native/observatory.mjs";

export async function cycle({
  directory = dataDirectory(),
  now = Date.now(),
  maxSources = 2,
  fetcher = secureFetch,
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(maxSources) || maxSources < 0 || maxSources > 3) {
    throw new Error("Invalid bounded-cycle parameters");
  }
  assertRunning(directory, "perception-cycle");
  const heartbeat = tick(directory, now);
  const effective = activeConfig(directory).genome;
  const sources = reserveDue(directory, now, maxSources, effective.observationMs);
  const processed = [];
  for (const source of sources) {
    let added = 0;
    let duplicates = 0;
    try {
      const response = await fetcher(source);
      if (!response || typeof response.modified !== "boolean") {
        throw new Error("Invalid approved-source transport response");
      }
      assertRunning(directory, "persist-perception-response");
      if (response.modified) {
        const items = parseItems(source, response.text);
        for (const item of items) {
          const normalized = normalizeObservation(source, item);
          const result = withExclusive(directory, () => {
            assertRunning(directory, "persist-observation");
            return storeRecord(directory, normalized, readIdentity(directory).id, now);
          });
          const kind = gleamObservatory.signal_kind(
            gleamObservatory.compare("", normalized.hash, 1),
          );
          if (kind === "discovery") {
            // Re-attempting this idempotent key repairs a crash between
            // durable memory write and journal append.
            recordSignal(kind, 1, {
              directory,
              key: "observation:" + normalized.hash,
            });
          }
          added += Number(result.created);
          duplicates += Number(!result.created);
        }
      }
      markSourceStatus(directory, source.id, {
        status: response.modified ? "ok" : "not-modified",
        etag: response.etag,
        lastModified: response.lastModified,
      });
      processed.push({ id: source.id, name: source.name, ok: true, added, duplicates,
                       modified: response.modified });
    } catch (error) {
      markSourceStatus(directory, source.id, { status: error.message });
      processed.push({
        id: source.id, name: source.name, ok: false, error: String(error.message).slice(0, 180),
      });
    }
  }
  return {
    heartbeat: { due: heartbeat.due, emitted: Boolean(heartbeat.emitted) },
    sourcesDue: sources.length,
    observationIntervalFloorMs: effective.observationMs,
    processed,
    memory: memoryStats(directory),
  };
}
