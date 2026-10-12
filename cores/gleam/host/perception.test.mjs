import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birth, status, backup } from "./runtime.mjs";
import { cycle } from "./cycle.mjs";
import { listSources, registerSource, setSourceEnabled } from "./perception.mjs";
import {
  findRecords, listRecords, memoryStats, normalizeObservation, storeRecord,
} from "./memory.mjs";
import { createBundle, importBundle, exportFile, importFile } from "./replication.mjs";
import { withExclusive, readIdentity } from "./store.mjs";

const GOOD_FEED = JSON.stringify({
  version: "https://jsonfeed.org/version/1.1",
  title: "Research Updates",
  items: [
    { id: "a", title: "Gleam Language Release",
      url: "https://example.org/a", summary: "Gleam becomes more capable" },
    { id: "b", title: "Rust Compiler News",
      url: "https://example.org/b", summary: "Compiler release notes" },
  ],
});

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "eldritch-senses-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  birth(directory);
  return directory;
}

function source(directory) {
  const entry = registerSource(
    directory, "Research Updates", "https://example.org/feed.json",
    "jsonfeed", 300_000);
  assert.equal(entry.enabled, false);
  return setSourceEnabled(directory, entry.id, true);
}

function mockedFeed(s) {
  assert.equal(s.url, "https://example.org/feed.json");
  return Promise.resolve({
    modified: true, text: GOOD_FEED, etag: '"v1"', lastModified: null,
  });
}

test("sources are opt-in and strictly rate-limited", (t) => {
  const dir = fixture(t);
  const entry = registerSource(
    dir, "A", "https://example.org/feed.json", "jsonfeed", 300_000);
  assert.equal(listSources(dir).length, 1);
  assert.equal(entry.enabled, false);
  assert.throws(() => registerSource(
    dir, "B", "http://example.org/feed", "jsonfeed", 300_000));
  assert.throws(() => registerSource(
    dir, "B", "https://127.0.0.1/feed", "jsonfeed", 300_000));
  assert.throws(() => registerSource(
    dir, "B", "https://example.org/feed", "jsonfeed", 1000));
  assert.throws(() => registerSource(
    dir, "Fake", "https://api.github.com.evil.org/releases", "github-releases", 300_000));
});

test("scheduled cycle ingests permitted feed and Gleam records discoveries", async (t) => {
  const dir = fixture(t);
  const entry = source(dir);
  const now = Date.now() + 2000;
  const first = await cycle({ directory: dir, now, fetcher: mockedFeed });
  assert.equal(first.sourcesDue, 1);
  assert.equal(first.processed[0].added, 2);
  assert.equal(first.memory.observations, 2);
  assert.equal(status(dir).eventCount, 3);
  assert.match(status(dir).line, /discoveries=2/);
  const second = await cycle({ directory: dir, now: now + 10_000, fetcher: mockedFeed });
  assert.equal(second.sourcesDue, 0);
  const enabledAgain = setSourceEnabled(dir, entry.id, true);
  assert.equal(enabledAgain.enabled, true);
  const third = await cycle({ directory: dir, now: Date.now() + 3000, fetcher: mockedFeed });
  assert.equal(third.processed[0].added, 0);
  assert.equal(third.processed[0].duplicates, 2);
  assert.equal(memoryStats(dir).observations, 2);
  assert.equal(status(dir).eventCount, 3);
  const match = findRecords(dir, "gleam");
  assert.equal(match.length, 1);
  assert.equal(match[0].source.name, "Research Updates");
});

test("conditional 304 does not create observations", async (t) => {
  const dir = fixture(t);
  source(dir);
  const result = await cycle({ directory: dir, now: Date.now() + 1000,
    fetcher: async () => ({ modified: false }) });
  assert.equal(result.sourcesDue, 1);
  assert.equal(result.processed[0].modified, false);
  assert.equal(memoryStats(dir).observations, 0);
});

test("malformed feeds fail safely and defer retries", async (t) => {
  const dir = fixture(t);
  source(dir);
  const now = Date.now() + 1000;
  const broken = await cycle({ directory: dir, now,
    fetcher: async () => ({ modified: true, text: "<xml>" }) });
  assert.equal(broken.processed[0].ok, false);
  assert.equal(memoryStats(dir).observations, 0);
  assert.ok(listSources(dir)[0].lastError);
  const noRetry = await cycle({ directory: dir, now: now + 1000, fetcher: mockedFeed });
  assert.equal(noRetry.sourcesDue, 0);
});

test("provenance hashes detect modifications and memory persists across restarts", (t) => {
  const dir = fixture(t);
  const entry = { name: "Science", url: "https://example.org/feed.json" };
  const a = normalizeObservation(entry, { id: "a", title: "First", summary: "", url: "" });
  const b = normalizeObservation(entry, { id: "a", title: "Changed", summary: "", url: "" });
  assert.notEqual(a.hash, b.hash);
  const identity = birth(dir).id;
  withExclusive(dir, () => {
    assert.equal(storeRecord(dir, a, identity).created, true);
    assert.equal(storeRecord(dir, a, identity).created, false);
  });
  assert.equal(memoryStats(dir).observations, 1);
  assert.equal(listRecords(dir)[0].source.url, entry.url);
  assert.equal(birth(dir).id, identity);
});

test("signed bundles sync only verified immutable records between offline nodes", (t) => {
  const one = fixture(t);
  const two = fixture(t);
  const previous = process.env.ELDRITCH_SYNC_KEY;
  process.env.ELDRITCH_SYNC_KEY = "this-is-a-long-offline-shared-test-only-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.ELDRITCH_SYNC_KEY;
    else process.env.ELDRITCH_SYNC_KEY = previous;
  });
  const normalized = normalizeObservation(
    { name: "Source", url: "https://example.org/feed.json" },
    { id: "a", title: "Astrophysics", summary: "A discovery", url: "" });
  withExclusive(one, () => storeRecord(one, normalized, readIdentity(one).id));
  const bundle = createBundle(one);
  const accepted = importBundle(two, bundle);
  assert.equal(accepted.added, 1);
  assert.equal(importBundle(two, bundle).added, 0);
  assert.equal(memoryStats(two).observations, 1);
  assert.equal(status(two).eventCount, 0);
  const corrupted = structuredClone(bundle);
  corrupted.payload.records[0].item.title = "Rewritten by attacker";
  assert.throws(() => importBundle(two, corrupted), /signature|integrity/i);
  const file = join(one, "export.json");
  exportFile(one, file);
  assert.equal(importFile(two, file).added, 0);
  const badFile = join(one, "tampered.json");
  writeFileSync(badFile, readFileSync(file, "utf8").replace("Astrophysics", "Hacked"));
  assert.throws(() => importFile(two, badFile), /signature/i);
});

test("backup includes approved sources and observations", (t) => {
  const dir = fixture(t);
  const dest = mkdtempSync(join(tmpdir(), "eldritch-copy-"));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  const src = source(dir);
  const item = normalizeObservation(src, {
    id: "record", title: "Persistent science", summary: "Proof", url: "" });
  withExclusive(dir, () => storeRecord(dir, item, readIdentity(dir).id));
  backup(dest, dir);
  assert.equal(memoryStats(dest).observations, 1);
  assert.equal(listSources(dest).length, 1);
  assert.equal(status(dest).identity, status(dir).identity);
  assert.throws(() => backup(join(dir, "nested"), dir), /outside/);
});
