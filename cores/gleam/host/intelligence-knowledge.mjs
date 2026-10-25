// Bounded, durable knowledge graph. Uses the existing atomic JSON store.
// This is a separate operator-owned graph, not the organism identity or journal.
import { join } from "node:path";
import { mkdirSync, existsSync } from "node:fs";
import { readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
const valid = s => typeof s === "string" && /^[a-z][a-z0-9:_-]{0,79}$/.test(s);
const file = dir => join(dir, "intelligence-knowledge.json");
export function readKnowledge(dir) {
  const data = existsSync(file(dir)) ? readJsonFile(file(dir), "Intelligence knowledge") : null;
  if (data === null) return { schema: 1, revision: 0, facts: [] };
  if (data.schema !== 1 || !Number.isSafeInteger(data.revision) ||
      data.revision < 0 || !Array.isArray(data.facts) || data.facts.length > 2048 ||
      !data.facts.every(f => valid(f.subject) && valid(f.predicate) &&
        valid(f.object) && valid(f.source)))
    throw Error("Invalid persisted knowledge graph");
  return data;
}
export function rememberFact(dir, fact) {
  if (!fact || ![fact.subject, fact.predicate, fact.object, fact.source].every(valid))
    throw Error("Invalid sourced fact");
  mkdirSync(dir, { recursive: true });
  return withExclusive(dir, () => {
    const data = readKnowledge(dir);
    const exists = data.facts.some(f => f.subject === fact.subject &&
      f.predicate === fact.predicate && f.object === fact.object &&
      f.source === fact.source);
    if (exists) return { revision: data.revision, inserted: false };
    if (data.facts.length >= 2048 || data.revision >= Number.MAX_SAFE_INTEGER)
      throw Error("Knowledge capacity exhausted");
    const next = { schema: 1, revision: data.revision + 1,
      facts: [...data.facts, { subject: fact.subject, predicate: fact.predicate,
        object: fact.object, source: fact.source }] };
    writeAtomicJSON(file(dir), next);
    return { revision: next.revision, inserted: true };
  });
}
