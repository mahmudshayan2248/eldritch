// Code-first Phase 6 intelligence: pure deterministic policy and gold fixtures.
// This file has no network, persistence, generated code or external dependencies.

export const LABELS = Object.freeze(["software", "science", "business", "general"]);
const LABEL_SET = new Set(LABELS);
export const RULE_VERSION = "eldritch-rules/1";
export const MIN_RULE_CONFIDENCE = 80;
const VOCABULARY = Object.freeze({
  software: ["code", "compiler", "database", "javascript", "python",
    "gleam", "erlang", "rust", "software", "github", "server", "programming",
    "api", "deployment", "algorithm", "function", "binary", "debugging"],
  science: ["biology", "cell", "gene", "protein", "chemistry", "physics",
    "experiment", "laboratory", "microscope", "molecule", "organism",
    "evolution", "research", "scientific", "enzyme", "astronomy", "nebula"],
  business: ["customer", "invoice", "revenue", "profit", "finance",
    "accounting", "sales", "investment", "marketing", "checkout",
    "merchant", "pricing", "budget", "commerce", "business", "retail"],
});

export function validateText(text) {
  if (typeof text !== "string" || !text.trim() ||
      Buffer.byteLength(text, "utf8") > 2048 || text.includes("\u0000")) {
    throw new Error("Text must contain 1–2048 UTF-8 bytes and no NUL characters");
  }
  return text;
}

export function validateLabel(value) {
  if (typeof value !== "string" || !LABEL_SET.has(value)) {
    throw new Error("Classification label is not allowlisted");
  }
  return value;
}

export function classifyCode(text) {
  validateText(text);
  const tokens = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const scored = Object.entries(VOCABULARY).map(([label, words]) => ({
    label, count: words.filter(word => tokens.has(word)).length,
  }));
  scored.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "en"));
  const best = scored[0], runnerUp = scored[1];
  if (!best.count || best.count === runnerUp.count) {
    return { label: "general", confidence: best.count ? 25 : 0,
      method: RULE_VERSION, hits: best.count };
  }
  return {
    label: best.label,
    confidence: best.count >= 2 ? 96 : runnerUp.count > 0 ? 81 : 85,
    method: RULE_VERSION,
    hits: best.count,
  };
}

// Static, author-reviewed benchmark labels. Not a training dataset or a
// claim that a future language model will necessarily classify correctly.
export const BENCHMARK = Object.freeze({
  version: "eldritch-intelligence-fixtures/1",
  training: Object.freeze([
    { text: "Fix debugging errors in the compiler", expected: "software" },
    { text: "The database API requires programming changes", expected: "software" },
    { text: "Researchers examined a new protein using a microscope", expected: "science" },
    { text: "Laboratory results show enzyme activity", expected: "science" },
    { text: "Analyze revenue and sales for the business", expected: "business" },
    { text: "Merchants review checkout pricing", expected: "business" },
    { text: "A printed page was placed beside the window", expected: "general" },
    { text: "We discussed an entirely unrelated subject", expected: "general" },
    { text: "Scientists tracked unusually bright celestial objects", expected: "science" },
    { text: "A shop owner reviewed yearly operating expenses", expected: "business" },
  ]),
  holdout: Object.freeze([
    { text: "A new Rust compiler is available", expected: "software" },
    { text: "The team troubleshot a failing function", expected: "software" },
    { text: "Cells absorb molecules through membranes", expected: "science" },
    { text: "The telescope captured a distant nebula", expected: "science" },
    { text: "Customer invoices were processed", expected: "business" },
    { text: "The store's monthly earnings increased", expected: "business" },
    { text: "Morning rain interrupted the picnic", expected: "general" },
    { text: "A painting was displayed near the entrance", expected: "general" },
    { text: "Astronomers searched for planets orbiting nearby stars", expected: "science" },
    { text: "An online store calculated the cost of shipping orders", expected: "business" },
  ]),
});

export function benchmarkCode(fixtures = BENCHMARK) {
  const partition = (samples) => {
    const results = samples.map(sample => ({
      expected: validateLabel(sample.expected),
      predicted: classifyCode(sample.text).label,
    }));
    return {
      total: results.length,
      correct: results.filter(item => item.expected === item.predicted).length,
      accuracy: results.length ?
        Number((results.filter(item => item.expected === item.predicted).length /
          results.length).toFixed(3)) : 0,
    };
  };
  return {
    benchmark: fixtures.version,
    rules: RULE_VERSION,
    train: partition(fixtures.training),
    holdout: partition(fixtures.holdout),
  };
}
