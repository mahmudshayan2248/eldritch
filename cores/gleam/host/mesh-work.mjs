// Pure, deterministic allowlisted work performed by an ELDRITCH worker.
// No shell, eval, imports, arbitrary URLs, code generation or external side effects.
import { createHash } from "node:crypto";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const HEX = /^[0-9a-f]{64}$/;
const TYPES = new Set(["text_analysis", "numeric_profile"]);

export function validateWork(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !TYPES.has(input.type)) throw new Error("Unsupported work type");
  const keys = Object.keys(input).sort();
  if (input.type === "text_analysis") {
    if (keys.join(",") !== "text,type" && keys.join(",") !== "sourceHash,text,type") {
      throw new Error("Unexpected text-work fields");
    }
    if (typeof input.text !== "string" || !input.text.trim() ||
        Buffer.byteLength(input.text, "utf8") > 4096) {
      throw new Error("Text work must be nonempty and at most 4096 UTF-8 bytes");
    }
    if (input.sourceHash !== undefined && !HEX.test(input.sourceHash)) {
      throw new Error("Invalid source observation hash");
    }
    return Object.freeze({
      type: "text_analysis", text: input.text,
      ...(input.sourceHash ? { sourceHash: input.sourceHash } : {}),
    });
  }
  if (keys.join(",") !== "samples,type" || !Array.isArray(input.samples) ||
      input.samples.length < 2 || input.samples.length > 64 ||
      input.samples.some((x) => typeof x !== "number" || !Number.isFinite(x) ||
        Math.abs(x) > 100_000)) {
    throw new Error("Numeric work requires 2–64 finite bounded samples");
  }
  return Object.freeze({ type: "numeric_profile", samples: [...input.samples] });
}

export function executeWork(raw) {
  const work = validateWork(raw);
  if (work.type === "text_analysis") {
    const words = (work.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    const frequencies = new Map();
    for (const word of words) {
      frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    }
    const top = [...frequencies.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))
      .slice(0, 12).map(([term, count]) => ({ term, count }));
    return {
      version: 1, type: work.type, sha256: hash(work.text),
      wordCount: words.length, uniqueWords: frequencies.size,
      characters: [...work.text].length,
      top,
      ...(work.sourceHash ? { sourceHash: work.sourceHash } : {}),
    };
  }
  const samples = work.samples;
  const sum = samples.reduce((s, x) => s + x, 0);
  const average = sum / samples.length;
  const variance = samples.reduce((s, x) => s + (x - average) ** 2, 0) / samples.length;
  return {
    version: 1, type: work.type, sha256: hash(JSON.stringify(samples)),
    count: samples.length,
    min: Math.min(...samples), max: Math.max(...samples),
    mean: Number(average.toFixed(6)),
    variance: Number(variance.toFixed(6)),
  };
}

export function workFingerprint(raw) {
  return hash(JSON.stringify(validateWork(raw)));
}

export function verifyResult(rawWork, output) {
  const expected = executeWork(rawWork);
  if (!output || typeof output !== "object" || Array.isArray(output) ||
      JSON.stringify(output) !== JSON.stringify(expected)) {
    throw new Error("Worker result failed deterministic verification");
  }
  return expected;
}
