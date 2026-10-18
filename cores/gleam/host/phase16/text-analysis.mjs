// Bounded, local-only text operations for memory analysis and task planning.
import {
  LIMITS, assert, boundedArray, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";

const WORD_PATTERN = /[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;
const SENTENCE_PATTERN = /[^.!?。！？]+[.!?。！？]*/gu;
export function normalizeText(input, options = {}) {
  text(input);
  object(options);
  let result = input.normalize("NFKC");
  if (options.lowercase !== false) result = result.toLocaleLowerCase("en");
  if (options.trim !== false) result = result.trim();
  if (options.collapseWhitespace !== false) {
    result = result.replace(/\s+/gu, " ");
  }
  return result;
}
export function tokenizeText(input, options = {}) {
  const normalized = normalizeText(input, options);
  const tokens = normalized.match(WORD_PATTERN) ?? [];
  assert(tokens.length <= 8192, "E_TOKENS", "Token limit exceeded");
  return tokens;
}
export function extractSentences(input) {
  const raw = text(input);
  const sentences = (raw.match(SENTENCE_PATTERN) ?? [])
    .map(line => line.trim()).filter(Boolean);
  return boundedArray(sentences, 2048);
}
export function wordFrequencies(input, options = {}) {
  const tokens = tokenizeText(input, options);
  const stopWords = new Set(boundedArray(options.stopWords ?? [], 1024)
    .map(item => normalizeText(text(item, 256))));
  const counts = new Map();
  for (const token of tokens) {
    if (stopWords.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const top = integer(options.limit ?? 128, 1, 1024, "frequency limit");
  return [...counts].sort((a, b) => b[1] - a[1] ||
    a[0].localeCompare(b[0])).slice(0, top)
    .map(([term, count]) => ({ term, count,
      share: tokens.length ? count / tokens.length : 0 }));
}
export function ngrams(input, size = 2, limit = 1024) {
  const words = tokenizeText(input);
  integer(size, 1, 8, "n-gram size");
  integer(limit, 1, 2048, "n-gram limit");
  const results = [];
  for (let at = 0; at + size <= words.length; at++) {
    results.push(words.slice(at, at + size).join(" "));
    if (results.length >= limit) break;
  }
  return results;
}
export function ngramFrequencies(input, size = 2) {
  const grams = ngrams(input, size, 2048);
  const counts = new Map();
  for (const gram of grams) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] ||
    a[0].localeCompare(b[0])).map(([gram, count]) => ({ gram, count }));
}
export function jaccardSimilarity(a, b) {
  const first = new Set(tokenizeText(a));
  const second = new Set(tokenizeText(b));
  const intersection = [...first].filter(token => second.has(token)).length;
  const union = first.size + second.size - intersection;
  return union ? intersection / union : 1;
}
export function diceSimilarity(a, b) {
  const first = new Set(tokenizeText(a));
  const second = new Set(tokenizeText(b));
  const intersection = [...first].filter(token => second.has(token)).length;
  return first.size + second.size ?
    2 * intersection / (first.size + second.size) : 1;
}
export function cosineSimilarity(a, b) {
  const tokensA = tokenizeText(a);
  const tokensB = tokenizeText(b);
  const freqA = new Map();
  const freqB = new Map();
  for (const token of tokensA) freqA.set(token, (freqA.get(token) ?? 0) + 1);
  for (const token of tokensB) freqB.set(token, (freqB.get(token) ?? 0) + 1);
  let dot = 0, normA = 0, normB = 0;
  for (const value of freqA.values()) normA += value * value;
  for (const value of freqB.values()) normB += value * value;
  for (const [token, value] of freqA) {
    dot += value * (freqB.get(token) ?? 0);
  }
  const denominator = Math.sqrt(normA * normB);
  return denominator ? dot / denominator : (normA === normB ? 1 : 0);
}
export function levenshteinDistance(a, b, maximum = 4096) {
  text(a, maximum);
  text(b, maximum);
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1,
        previous + Number(a[i - 1] !== b[j - 1]));
      previous = old;
    }
  }
  return row[b.length];
}
export function closestText(target, candidates, options = {}) {
  text(target, 4096);
  const rows = boundedArray(candidates, 256).map(value => text(value, 4096));
  const method = options.method ?? "jaccard";
  assert(["jaccard", "cosine", "dice", "edit"].includes(method),
    "E_SIMILARITY", "Unsupported similarity method");
  const scored = rows.map((candidate, index) => {
    const score = method === "jaccard" ?
      jaccardSimilarity(target, candidate) :
      method === "cosine" ? cosineSimilarity(target, candidate) :
      method === "dice" ? diceSimilarity(target, candidate) :
      1 / (1 + levenshteinDistance(target, candidate));
    return { index, candidate, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, integer(options.limit ?? 10, 1, 256));
}
export function extractKeywords(input, options = {}) {
  const frequency = wordFrequencies(input, {
    stopWords: options.stopWords ?? [], limit: 1024,
  });
  const minLength = integer(options.minLength ?? 3, 1, 64);
  const minCount = integer(options.minCount ?? 1, 1, 8192);
  const limit = integer(options.limit ?? 20, 1, 256);
  return frequency.filter(item => item.term.length >= minLength &&
    item.count >= minCount).slice(0, limit);
}
export function extractQuotedPhrases(input, limit = 128) {
  text(input);
  integer(limit, 1, 1024);
  const matcher = /"([^"\n]{1,512})"|'([^'\n]{1,512})'/gu;
  const results = [];
  for (const match of input.matchAll(matcher)) {
    results.push({ value: match[1] ?? match[2], start: match.index,
      end: match.index + match[0].length });
    if (results.length >= limit) break;
  }
  return results;
}
export function extractIdentifiers(input) {
  text(input);
  const result = new Set();
  for (const match of input.matchAll(/\b[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*\b/gu)) {
    result.add(match[0]);
    if (result.size >= 2048) break;
  }
  return [...result].sort();
}
export function textFingerprint(input) {
  const words = tokenizeText(input);
  const distinct = new Set(words);
  return {
    chars: input.length,
    words: words.length,
    uniqueWords: distinct.size,
    sentences: extractSentences(input).length,
    averageWordLength: words.length ?
      words.reduce((total, word) => total + word.length, 0) / words.length : 0,
    vocabularyRatio: words.length ? distinct.size / words.length : 0,
  };
}
export function summaryCandidates(input, count = 3) {
  const sentences = extractSentences(input);
  integer(count, 1, 32);
  const frequencies = new Map(wordFrequencies(input, { limit: 1024 })
    .map(item => [item.term, item.count]));
  const scores = sentences.map((sentence, index) => {
    const tokens = tokenizeText(sentence);
    const unique = new Set(tokens);
    const score = [...unique].reduce((sum, token) =>
      sum + (frequencies.get(token) ?? 0), 0) /
      Math.sqrt(1 + tokens.length);
    return { index, sentence, score };
  });
  return scores.sort((a, b) => b.score - a.score ||
    a.index - b.index).slice(0, count)
    .sort((a, b) => a.index - b.index);
}
export function redactPatterns(input, patterns) {
  let source = text(input);
  boundedArray(patterns, 32);
  for (const rule of patterns) {
    object(rule);
    const literal = text(rule.literal, 128);
    assert(literal.length > 0, "E_REDACT", "Empty literal forbidden");
    const replacement = text(rule.replacement ?? "[REDACTED]", 128);
    source = source.split(literal).join(replacement);
  }
  return text(source);
}
export function excerptMatches(input, query, radius = 48, limit = 20) {
  const source = text(input);
  const needle = text(query, 256);
  assert(needle.length > 0, "E_QUERY", "Empty excerpt query");
  integer(radius, 0, 1024);
  integer(limit, 1, 256);
  const normalized = source.toLocaleLowerCase("en");
  const match = needle.toLocaleLowerCase("en");
  const excerpts = [];
  let cursor = 0;
  while (excerpts.length < limit) {
    const index = normalized.indexOf(match, cursor);
    if (index < 0) break;
    const start = Math.max(0, index - radius);
    const end = Math.min(source.length, index + needle.length + radius);
    excerpts.push({ start, end, matchAt: index,
      excerpt: source.slice(start, end) });
    cursor = index + match.length;
  }
  return excerpts;
}
export function textSections(input, headings) {
  const source = text(input);
  const titles = boundedArray(headings, 128).map(item => text(item, 256));
  const indices = titles.map(title => ({
    title, index: source.indexOf(title),
  })).filter(item => item.index >= 0)
    .sort((a, b) => a.index - b.index);
  return indices.map((entry, i) => ({
    title: entry.title,
    start: entry.index,
    end: indices[i + 1]?.index ?? source.length,
    content: source.slice(entry.index, indices[i + 1]?.index ?? source.length),
  }));
}
