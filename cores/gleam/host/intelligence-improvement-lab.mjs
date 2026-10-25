// Deterministic mutation search for the risk-aware decision kernel.
// Candidate functions are fixed audited strategies; no eval or arbitrary scripts.
import { performance } from "node:perf_hooks";
import { proposeRevision, sourceDigest } from "./intelligence-self-revision.mjs";
import { verifyTieBreakCandidate } from "./intelligence-heldout-verifier.mjs";
const TARGET = "cores/gleam/host/intelligence-planner.mjs";
const ORIGINAL = 'a.id.localeCompare(b.id,"en")';
const CANDIDATES = [
  { id: "lexical-tie", replacement: '(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)' },
  { id: "locale-tie", replacement: 'a.id.localeCompare(b.id,"en")' },
];
const score = (a,b) => b.utility - a.utility;
function oracle(a,b) { return score(a,b) || a.id.localeCompare(b.id,"en"); }
function candidateCompare(id,a,b) {
  if (id === "lexical-tie") return score(a,b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return oracle(a,b);
}
function corpus(size) {
  let seed = 0x1a2b3c4d;
  const random = () => { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed; };
  return Array.from({length:size},(_,i)=>({
    id: "candidate" + String(i).padStart(5,"0"),
    utility: (random() % 100) / 10, risk: (random() % 10) / 10,
  }));
}
export function searchDecisionOptimization(source, { size = 256, repetitions = 50 } = {}) {
  if (typeof source !== "string" || source.split(ORIGINAL).length !== 2 ||
      !Number.isSafeInteger(size) || size < 8 || size > 2048 ||
      !Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 1000)
    throw Error("Invalid optimization source or budget");
  const input = corpus(size);
  const expected = input.slice().sort(oracle).map(x=>x.id).join(",");
  const results = [];
  for (const strategy of CANDIDATES) {
    const actual = input.slice().sort((a,b)=>candidateCompare(strategy.id,a,b))
      .map(x=>x.id).join(",");
    const correct = actual === expected;
    const times = [];
    if (correct) for (let i=0;i<repetitions;i++) {
      const start = performance.now();
      input.slice().sort((a,b)=>candidateCompare(strategy.id,a,b));
      times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    results.push({ id:strategy.id, correct,
      p50Ms:correct?times[Math.floor((times.length-1)*0.5)]:null,
      p95Ms:correct?times[Math.ceil(times.length*0.95)-1]:null });
  }
  const heldout = verifyTieBreakCandidate();
  const baseline = results.find(x=>x.id==="locale-tie");
  const improved = results.find(x=>x.id==="lexical-tie");
  // Benchmarks are advisory. Never auto-promote on noisy microbenchmark results.
  const proposal = improved.correct && heldout.equivalent && improved.p95Ms < baseline.p95Ms ?
    proposeRevision({path:TARGET,original:source,
      replacement:source.replace(ORIGINAL,CANDIDATES[0].replacement),
      rationale:"Candidate deterministic tie-break optimization; requires independent regression tests",
      expectedSha256:sourceDigest(source)}) : null;
  return {schema:1, mode:"offline-proposal-only", corpusSize:size,
    repetitions, results, heldout, proposal, applied:false,
    requiresHumanApproval:true };
}
