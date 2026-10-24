// Phase 24: opt-in, bounded local deterministic worker microbenchmarks.
// No outbound requests, disk writes, mesh jobs, local models or shell scripts.
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { executeWork, verifyResult } from "./mesh-work.mjs";

export const BENCHMARK_ACK = "RUN_LOCAL_DETERMINISTIC_WORK_BENCHMARK";
export const MAX_BENCHMARK_ITERATIONS = 32;
const specs=Object.freeze([
  {name:"numeric_profile_64",spec:{type:"numeric_profile",
    samples:Array.from({length:64},(_,i)=>((i*31)%127)-63)}},
  {name:"text_analysis_2048",spec:{type:"text_analysis",
    text:"eldritch safe bounded worker sample ".repeat(64).slice(0,2048)}},
]);
const round = n => Math.round(n*1000)/1000;
const digest = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");

export function runLocalWorkerBenchmark(acknowledgement,
  iterations=12, clock=()=>performance.now()) {
  if (acknowledgement!==BENCHMARK_ACK) {
    throw Error("Explicit RUN_LOCAL_DETERMINISTIC_WORK_BENCHMARK required");
  }
  if(!Number.isSafeInteger(iterations) || iterations<2 ||
      iterations>MAX_BENCHMARK_ITERATIONS ||
      typeof clock!=="function") {
    throw Error("Worker benchmark iterations must be 2–32");
  }
  const results=[];
  for(const fixture of specs) {
    const expected=executeWork(fixture.spec);
    verifyResult(fixture.spec,expected);
    // Warm-up; never record as timed evidence.
    for(let i=0;i<4;i++) verifyResult(fixture.spec,executeWork(fixture.spec));
    const durations=[];
    for(let i=0;i<iterations;i++){
      const start=clock();
      const actual=executeWork(fixture.spec);
      const end=clock();
      verifyResult(fixture.spec,actual);
      if(!Number.isFinite(start)||!Number.isFinite(end)||
        end<start || end-start>60_000) {
        throw Error("Unreliable local benchmark monotonic clock");
      }
      durations.push(round((end-start)*1000));
    }
    const sorted=[...durations].sort((a,b)=>a-b);
    const percentile=p=>sorted[Math.min(sorted.length-1,
      Math.max(0,Math.ceil(p*sorted.length)-1))];
    results.push({
      name:fixture.name,iterations,
      medianMicroseconds:percentile(.5),
      p95Microseconds:percentile(.95),
      minMicroseconds:sorted[0],
      maxMicroseconds:sorted.at(-1),
      outputFingerprint:digest(expected),
    });
  }
  return {
    schema:1,runType:"bounded-local-microbenchmark",at:Date.now(),
    readOnly:true,noNetwork:true,noPersistence:true,
    noSchedulingChange:true,noWorkerClaim:true,
    unit:"microseconds",timing:"local-monotonic-wall-clock",
    comparability:"not-a-cross-host-normalized-performance-score",
    measurements:results,
  };
}
