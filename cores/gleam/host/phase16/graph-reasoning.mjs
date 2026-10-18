// Conservative bounded rule inference on explicitly sourced knowledge edges.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone,
} from "./primitives.mjs";
import { normalizeKnowledge } from "./knowledge-graph.mjs";

export function normalizeInferenceRule(raw) {
  object(raw, "inference rule");
  const id = identifier(raw.id);
  const conclusion = identifier(raw.conclusion);
  const premises = boundedArray(raw.premises, 4)
    .map(identifier);
  assert(premises.length > 0 && premises.length <= 3,
    "E_INFERENCE_RULE", "Premise arity must be one to three");
  const confidenceFactor = raw.confidenceFactor ?? 1;
  assert(typeof confidenceFactor === "number" &&
    Number.isFinite(confidenceFactor) &&
    confidenceFactor >= 0 && confidenceFactor <= 1,
    "E_INFERENCE_CONFIDENCE", "Invalid evidence weight");
  const reverse = raw.reverse === true;
  const maxDepth = integer(raw.maxDepth ?? 2, 1, 8);
  return { id, conclusion, premises, confidenceFactor, reverse, maxDepth };
}
export function validateRulebook(raw) {
  const rules = boundedArray(raw, 64).map(normalizeInferenceRule);
  const ids = new Set();
  for (const rule of rules) {
    assert(!ids.has(rule.id), "E_INFERENCE_DUP",
      "Repeated inference rule");
    ids.add(rule.id);
  }
  return rules.sort((a, b) => a.id.localeCompare(b.id));
}
export function reverseEdges(graph, kind) {
  return graph.relations.filter(edge => edge.kind === kind)
    .map(edge => ({
      from: edge.to, to: edge.from,
      kind, confidence: edge.confidence,
      provenance: [edge.id],
    }));
}
export function evidencePath(graph, kinds, maxDepth = 3) {
  const source = normalizeKnowledge(graph);
  const steps = boundedArray(kinds, 3).map(identifier);
  const depth = integer(maxDepth, 1, 8);
  const paths = [];
  const walk = (from, current, index, confidence, proof) => {
    if (index >= steps.length) {
      paths.push({ from, to: current, confidence,
        evidence: proof });
      return;
    }
    const edges = source.relations.filter(edge =>
      edge.from === current && edge.kind === steps[index]);
    for (const edge of edges) {
      if (proof.includes(edge.id)) continue;
      walk(from, edge.to, index + 1,
        confidence * edge.confidence, [...proof, edge.id]);
      assert(paths.length <= 4096, "E_INFERENCE_CAP",
        "Inference path enumeration exceeds limit");
    }
  };
  for (const entity of source.entities) {
    walk(entity.id, entity.id, 0, 1, []);
  }
  return paths.sort((a, b) => a.from.localeCompare(b.from) ||
    a.to.localeCompare(b.to));
}
export function inferRelations(raw, rules, options = {}) {
  const graph = normalizeKnowledge(raw);
  const book = validateRulebook(rules);
  object(options);
  const limit = integer(options.limit ?? 128, 1, 1024);
  const deduped = new Map();
  for (const rule of book) {
    const matches = evidencePath(graph, rule.premises, rule.maxDepth);
    for (const match of matches) {
      const key = JSON.stringify([
        match.from, match.to, rule.conclusion,
      ]);
      const evidence = {
        id: "inferred-" + digest({
          rule: rule.id, from: match.from, to: match.to,
          evidence: match.evidence,
        }).slice(0, 24),
        from: match.from, to: match.to,
        kind: rule.conclusion,
        confidence: match.confidence * rule.confidenceFactor,
        rule: rule.id,
        evidence: match.evidence,
        inferred: true,
        approved: false,
      };
      const prior = deduped.get(key);
      if (!prior || evidence.confidence > prior.confidence) {
        deduped.set(key, evidence);
      }
    }
  }
  const candidates = [...deduped.values()].sort((a, b) =>
    b.confidence - a.confidence || a.id.localeCompare(b.id))
    .slice(0, limit);
  return {
    candidates,
    totalCandidates: deduped.size,
    acceptedIntoKnowledge: 0,
    requiresHumanReview: true,
    noDerivedFactsPersisted: true,
  };
}
export function inferenceEvidence(graph, inference) {
  const source = normalizeKnowledge(graph);
  object(inference);
  const ids = boundedArray(inference.evidence, 16).map(identifier);
  const actual = ids.map(id => source.relations.find(edge => edge.id === id));
  assert(actual.every(Boolean), "E_INFERENCE_EVIDENCE",
    "Inference cites unavailable relation");
  const confidence = actual.reduce((score, edge) =>
    score * edge.confidence, 1);
  return { inference: inference.id,
    evidence: actual.map(edge => ({
      id: edge.id, kind: edge.kind,
      from: edge.from, to: edge.to,
      sources: edge.sources,
    })),
    upperBoundConfidence: confidence,
    verifiedReferences: true,
    establishedAsFact: false,
  };
}
export function contradictionPreview(raw, inferred) {
  const graph = normalizeKnowledge(raw);
  const rows = boundedArray(inferred, 1024);
  const collisions = [];
  for (const proposal of rows) {
    object(proposal);
    const existing = graph.relations.filter(edge =>
      edge.from === proposal.from && edge.to === proposal.to);
    for (const edge of existing) {
      if (edge.kind !== proposal.kind) collisions.push({
        proposed: proposal.id,
        existing: edge.id,
        relationKind: edge.kind,
        proposedKind: proposal.kind,
        logicalContradictionProven: false,
      });
    }
  }
  return { collisions, reviewRequired: collisions.length > 0,
    contradictionsProven: false };
}
export function connectivityHypothesis(raw, from, to, rules) {
  const graph = normalizeKnowledge(raw);
  const start = identifier(from);
  const end = identifier(to);
  const inferred = inferRelations(graph, rules);
  const matches = inferred.candidates.filter(item =>
    item.from === start && item.to === end);
  return {
    from: start, to: end,
    hypotheses: matches,
    directEvidence: graph.relations.filter(edge =>
      edge.from === start && edge.to === end).map(edge => edge.id),
    independentlyVerified: false,
    requiresReview: true,
  };
}
export function inferenceDiagnostics(raw, rules) {
  const graph = normalizeKnowledge(raw);
  const book = validateRulebook(rules);
  const preview = inferRelations(graph, book, { limit: 1024 });
  const lowConfidence = preview.candidates.filter(item =>
    item.confidence < 0.5).map(item => item.id);
  const existingKinds = new Set(graph.relations.map(edge => edge.kind));
  const novelKinds = book.map(rule => rule.conclusion)
    .filter(kind => !existingKinds.has(kind));
  return {
    rules: book.length,
    candidates: preview.totalCandidates,
    lowConfidence,
    novelKinds: [...new Set(novelKinds)].sort(),
    persisted: 0, graphFingerprint: digest(graph),
  };
}
