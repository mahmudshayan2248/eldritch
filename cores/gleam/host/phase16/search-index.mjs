// Local bounded inverted index with explainable TF-IDF ranking.
import {
  assert, boundedArray, digest, identifier, integer, object,
  safeClone, text,
} from "./primitives.mjs";
import { tokenizeText } from "./text-analysis.mjs";

export function normalizeDocument(raw) {
  object(raw, "document");
  const id = identifier(raw.id);
  const title = text(raw.title ?? "", 1024);
  const body = text(raw.body ?? "");
  const tags = boundedArray(raw.tags ?? [], 64)
    .map(value => identifier(value));
  const createdAt = integer(raw.createdAt ?? 0, 0,
    Number.MAX_SAFE_INTEGER);
  return { id, title, body, tags, createdAt };
}
export function normalizeCorpus(raw) {
  const docs = boundedArray(raw, 512, "search corpus")
    .map(normalizeDocument);
  const ids = new Set();
  for (const doc of docs) {
    assert(!ids.has(doc.id), "E_SEARCH_DUP", "Duplicate document id");
    ids.add(doc.id);
  }
  return docs.sort((a, b) => a.id.localeCompare(b.id));
}
export function buildIndex(raw, options = {}) {
  const docs = normalizeCorpus(raw);
  object(options);
  const stopWords = new Set(boundedArray(options.stopWords ?? [], 1024)
    .map(value => text(value, 128).toLowerCase()));
  const postings = new Map();
  const lengths = new Map();
  const titleLengths = new Map();
  for (const doc of docs) {
    const bodyTokens = tokenizeText(doc.body)
      .filter(token => !stopWords.has(token));
    const titleTokens = tokenizeText(doc.title)
      .filter(token => !stopWords.has(token));
    lengths.set(doc.id, bodyTokens.length);
    titleLengths.set(doc.id, titleTokens.length);
    const local = new Map();
    for (const word of bodyTokens) {
      if (!local.has(word)) local.set(word, { body: 0, title: 0 });
      local.get(word).body++;
    }
    for (const word of titleTokens) {
      if (!local.has(word)) local.set(word, { body: 0, title: 0 });
      local.get(word).title++;
    }
    for (const [term, frequencies] of local) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push({ id: doc.id, ...frequencies });
    }
  }
  const terms = Object.fromEntries([...postings].sort(([a], [b]) =>
    a.localeCompare(b)).map(([term, entries]) => [
    term, entries.sort((a, b) => a.id.localeCompare(b.id)),
  ]));
  return {
    schema: 1,
    documents: docs.map(({ id, title, tags, createdAt }) =>
      ({ id, title, tags, createdAt })),
    terms,
    lengths: Object.fromEntries(lengths),
    titleLengths: Object.fromEntries(titleLengths),
    totalDocuments: docs.length,
    totalTokens: [...lengths.values()].reduce((a, b) => a + b, 0),
    fingerprint: digest(docs),
  };
}
export function documentFrequency(index, term) {
  object(index, "index");
  const token = text(term, 128).toLowerCase();
  return index.terms[token]?.length ?? 0;
}
export function inverseDocumentFrequency(index, term) {
  const count = documentFrequency(index, term);
  return Math.log(1 + (index.totalDocuments - count + 0.5) /
    (count + 0.5));
}
export function rankSearch(index, query, options = {}) {
  object(index, "index");
  text(query, 2048);
  object(options);
  const words = [...new Set(tokenizeText(query))];
  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.75;
  assert(typeof k1 === "number" && k1 > 0 && k1 <= 10,
    "E_SEARCH_PARAM", "Unsupported saturation");
  assert(typeof b === "number" && b >= 0 && b <= 1,
    "E_SEARCH_PARAM", "Unsupported length normalization");
  const titleBoost = options.titleBoost ?? 2;
  assert(typeof titleBoost === "number" &&
    titleBoost >= 0 && titleBoost <= 10, "E_SEARCH_PARAM",
  "Unsupported title weight");
  const averageLength = index.totalDocuments ?
    index.totalTokens / index.totalDocuments : 0;
  const scores = new Map();
  const explanations = new Map();
  for (const word of words) {
    const postings = index.terms[word] ?? [];
    const idf = inverseDocumentFrequency(index, word);
    for (const row of postings) {
      const length = index.lengths[row.id] ?? 0;
      const freq = row.body + row.title * titleBoost;
      const normalized = 1 - b + b * (averageLength ?
        length / averageLength : 1);
      const contribution = idf * freq * (k1 + 1) /
        (freq + k1 * normalized);
      scores.set(row.id, (scores.get(row.id) ?? 0) + contribution);
      if (!explanations.has(row.id)) explanations.set(row.id, []);
      explanations.get(row.id).push({ term: word, idf,
        bodyMatches: row.body, titleMatches: row.title,
        contribution });
    }
  }
  const limit = integer(options.limit ?? 20, 1, 256);
  const indexed = new Map(index.documents.map(doc => [doc.id, doc]));
  return [...scores].sort((a, b) => b[1] - a[1] ||
    a[0].localeCompare(b[0])).slice(0, limit)
    .map(([id, score]) => ({ ...indexed.get(id), score,
      explanation: explanations.get(id) }));
}
export function booleanSearch(index, query) {
  object(index, "index");
  object(query, "boolean query");
  const term = query.term === undefined ? null :
    text(query.term, 128).toLowerCase();
  const all = boundedArray(query.all ?? [], 32);
  const any = boundedArray(query.any ?? [], 32);
  const none = boundedArray(query.none ?? [], 32);
  const allowed = new Set(index.documents.map(doc => doc.id));
  const posting = word => new Set(
    (index.terms[word.toLowerCase()] ?? []).map(row => row.id));
  if (term !== null) {
    const ids = posting(term);
    for (const id of [...allowed]) if (!ids.has(id)) allowed.delete(id);
  }
  for (const word of all) {
    const ids = posting(text(word, 128));
    for (const id of [...allowed]) if (!ids.has(id)) allowed.delete(id);
  }
  if (any.length) {
    const union = new Set();
    for (const word of any) {
      for (const id of posting(text(word, 128))) union.add(id);
    }
    for (const id of [...allowed]) if (!union.has(id)) allowed.delete(id);
  }
  for (const word of none) {
    for (const id of posting(text(word, 128))) allowed.delete(id);
  }
  return [...allowed].sort();
}
export function searchByTag(index, tags, match = "all") {
  object(index);
  const wanted = boundedArray(tags, 64).map(identifier);
  assert(["all", "any"].includes(match), "E_TAG_MATCH", "Invalid tag match");
  return index.documents.filter(doc => match === "all" ?
    wanted.every(tag => doc.tags.includes(tag)) :
    wanted.some(tag => doc.tags.includes(tag)));
}
export function suggestTerms(index, prefix, limit = 16) {
  object(index);
  const needle = text(prefix, 128).toLowerCase();
  integer(limit, 1, 128);
  return Object.keys(index.terms).filter(term =>
    term.startsWith(needle)).sort((a, b) =>
    documentFrequency(index, b) - documentFrequency(index, a) ||
    a.localeCompare(b)).slice(0, limit);
}
export function relatedDocuments(index, id, limit = 12) {
  object(index);
  const target = identifier(id);
  integer(limit, 1, 64);
  assert(index.documents.some(doc => doc.id === target), "E_SEARCH_DOC",
    "Unknown document");
  const overlapping = new Map();
  for (const rows of Object.values(index.terms)) {
    if (!rows.some(row => row.id === target)) continue;
    for (const row of rows) {
      if (row.id === target) continue;
      overlapping.set(row.id, (overlapping.get(row.id) ?? 0) + 1);
    }
  }
  return [...overlapping].sort((a, b) => b[1] - a[1] ||
    a[0].localeCompare(b[0])).slice(0, limit).map(([relatedId, count]) =>
    ({ id: relatedId, commonTerms: count }));
}
export function indexDiagnostics(index) {
  object(index);
  const frequencies = Object.entries(index.terms)
    .map(([term, postings]) => ({ term,
      documentFrequency: postings.length,
      totalOccurrences: postings.reduce((sum, item) =>
        sum + item.body + item.title, 0) }))
    .sort((a, b) => b.documentFrequency - a.documentFrequency ||
      a.term.localeCompare(b.term));
  return {
    docs: index.totalDocuments,
    vocabulary: Object.keys(index.terms).length,
    postings: frequencies.reduce((sum, item) =>
      sum + item.documentFrequency, 0),
    mostCommon: frequencies.slice(0, 20),
    fingerprint: index.fingerprint,
  };
}
export function rebuildIndex(index, docs) {
  object(index);
  const next = buildIndex(docs);
  return {
    changed: next.fingerprint !== index.fingerprint,
    previous: index.fingerprint,
    next: next.fingerprint,
    index: next,
  };
}
