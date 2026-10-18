// Phase 18: verified result dependencies, durable workflow steps and safety gates.
// All tests use disposable single-host directories; no real workers or network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { birth } from "./runtime.mjs";
import { executeWork } from "./mesh-work.mjs";
import { changeInterlock } from "./resilience-state.mjs";
import {
  previewResultWorkflow, stageResultWorkflow, inspectResultWorkflow,
  listResultWorkflows, stepResultWorkflow, provisionWorker,
  claimJob, finishJob, cancelJob, listJobs, meshStatus,
} from "./mesh-state.mjs";

const T = 1_700_000_000_000;
const STAGE = "STAGE_VERIFIED_RESULT_WORKFLOW";
const STEP = "STEP_VERIFIED_RESULT_WORKFLOW";
const numeric = () => ({ id: "phase18-numeric", nodes: [
  { id: "profile", type: "numeric_profile", input: { samples: [2, 5, 12, 23] } },
  { id: "derived", type: "numeric_profile", dependsOn: ["profile"],
    binding: { source: "profile", fields: ["min", "max", "mean"] } },
  { id: "final", type: "numeric_profile", dependsOn: ["derived"],
    binding: { source: "derived", fields: ["min", "max", "count"] } },
]});
const textPlan = () => ({ id: "phase18-text", nodes: [
  { id: "text", type: "text_analysis", input: { text: "apple banana apple pear" } },
  { id: "counts", type: "numeric_profile", dependsOn: ["text"],
    binding: { source: "text", fields: ["wordCount", "uniqueWords", "characters"] } },
]});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase18-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  birth(dir);
  return dir;
}
function finishNext(dir, worker, descriptor, now) {
  const claim = claimJob(dir, worker, now).job;
  assert.ok(claim, "authorized worker should receive queued workflow job");
  assert.equal(claim.id, descriptor.jobId);
  const result = executeWork(claim.spec);
  const finished = finishJob(dir, worker, claim.id, claim.leaseId, claim.fence, result, now + 1);
  assert.equal(finished.duplicate, false);
  return result;
}

test("preview is read-only, deterministic, binds numerical outputs and never initializes organism", t => {
  const dir = mkdtempSync(join(tmpdir(), "eldritch-phase18-empty-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = previewResultWorkflow(numeric());
  const b = previewResultWorkflow({ id: numeric().id, nodes: numeric().nodes.reverse() });
  assert.deepEqual(a, b);
  assert.equal(a.nodes.length, 3);
  assert.equal(a.readOnly, true);
  assert.equal(a.autoRun, false);
  assert.deepEqual(a.waves, [["profile"], ["derived"], ["final"]]);
  assert.equal(a.nodes.find(n => n.id === "derived").bindingSource, "profile");
  assert.throws(() => stageResultWorkflow(dir, numeric(), STAGE, T), /ENOENT|identity/);
});

test("invalid actions, unapproved inputs and invalid result fields fail closed", t => {
  const dir = fixture(t);
  const invalid = [
    { id: "phase18-shell", nodes: [{ id: "execute", type: "shell", input: { command: "whoami" } }] },
    { id: "phase18-model", nodes: [{ id: "inference", type: "local_inference", input: { prompt: "hello" } }] },
    { id: "phase18-fetch", nodes: [{ id: "fetcher", type: "fetch_url", input: { url: "https://example.com" } }] },
    { id: "phase18-unknown", nodes: [{ id: "profile", type: "numeric_profile",
      input: { samples: [1,2], command: "oops" } }] },
    { id: "phase18-wrong", nodes: [{ id: "profile", type: "numeric_profile",
      input: { samples: [1,2], type: "text_analysis" } }] },
    { id: "phase18-bind", nodes: [
      { id: "profile", type: "numeric_profile", input: { samples: [1, 2] } },
      { id: "derived", type: "numeric_profile", dependsOn: ["profile"],
        binding: { source: "profile", fields: ["unknown", "max"] } },
    ] },
    { id: "phase18-missing", nodes: [
      { id: "profile", type: "numeric_profile", input: { samples: [1, 2] } },
      { id: "derived", type: "numeric_profile",
        binding: { source: "profile", fields: ["min", "max"] } },
    ] },
    { id: "phase18-cycle", nodes: [
      { id: "first", type: "numeric_profile", dependsOn: ["second"],
        input: { samples: [1, 2] } },
      { id: "second", type: "numeric_profile", dependsOn: ["first"],
        input: { samples: [3, 4] } },
    ] },
    { id: "phase18-too-big", nodes: Array.from({length: 17}, (_, i) => ({
      id: "task" + i, type: "numeric_profile", input: { samples: [1, 2] },
    })) },
  ];
  for (const bad of invalid) {
    assert.throws(() => previewResultWorkflow(bad));
    assert.throws(() => stageResultWorkflow(dir, bad, STAGE, T));
  }
  assert.throws(() => stageResultWorkflow(dir, numeric(), "INVALID", T), /Explicit/);
  assert.throws(() => stepResultWorkflow(dir, numeric().id, "INVALID", 4, T), /Explicit/);
  assert.equal(listResultWorkflows(dir).workflows.length, 0);
});

test("persistent three-step numeric workflow passes verified outputs into new authorized jobs", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase18-worker", T);
  const staged = stageResultWorkflow(dir, numeric(), STAGE, T);
  assert.equal(staged.duplicate, false);
  const original = stageResultWorkflow(dir, numeric(), STAGE, T + 1);
  assert.equal(original.duplicate, true);
  const first = stepResultWorkflow(dir, numeric().id, STEP, 4, T + 2);
  assert.equal(first.dispatched, 1);
  assert.equal(first.jobs[0].nodeId, "profile");
  assert.equal(stepResultWorkflow(dir, numeric().id, STEP, 4, T + 3).dispatched, 0);
  const firstResult = finishNext(dir, "phase18-worker", first.jobs[0], T + 4);
  const second = stepResultWorkflow(dir, numeric().id, STEP, 4, T + 6);
  assert.equal(second.dispatched, 1);
  const secondSpec = listJobs(dir, 5, true).find(j => j.id === second.jobs[0].jobId).spec;
  assert.deepEqual(secondSpec, {type:"numeric_profile",
    samples:[firstResult.min, firstResult.max, firstResult.mean]});
  const secondResult = finishNext(dir, "phase18-worker", second.jobs[0], T + 7);
  const third = stepResultWorkflow(dir, numeric().id, STEP, 4, T + 9);
  assert.equal(third.dispatched, 1);
  const finalSpec = listJobs(dir, 5, true).find(j=>j.id===third.jobs[0].jobId).spec;
  assert.deepEqual(finalSpec, {type:"numeric_profile",
    samples:[secondResult.min, secondResult.max, secondResult.count]});
  finishNext(dir, "phase18-worker", third.jobs[0], T + 10);
  const view = inspectResultWorkflow(dir, numeric().id, T + 12);
  assert.equal(view.counts.done, 3);
  assert.equal(view.ticks, 3);
  assert.equal(stepResultWorkflow(dir, numeric().id, STEP, 4, T + 13).dispatched, 0);
  assert.equal(meshStatus(dir).counts.done, 3);
  assert.equal(view.unattended, false);
});

test("text-analysis metrics can feed a numeric profile but not untrusted text output", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase18-worker", T);
  stageResultWorkflow(dir, textPlan(), STAGE, T);
  const first = stepResultWorkflow(dir, textPlan().id, STEP, 4, T + 1);
  const result = finishNext(dir, "phase18-worker", first.jobs[0], T + 2);
  const derived = stepResultWorkflow(dir, textPlan().id, STEP, 4, T + 4);
  const spec = listJobs(dir, 10, true).find(j=>j.id===derived.jobs[0].jobId).spec;
  assert.deepEqual(spec.samples,[result.wordCount,result.uniqueWords,result.characters]);
  finishNext(dir, "phase18-worker", derived.jobs[0], T + 5);
  assert.equal(inspectResultWorkflow(dir, textPlan().id, T + 7).counts.done,2);
});

test("cancelled predecessors block their full downstream chain", t => {
  const dir = fixture(t);
  stageResultWorkflow(dir, numeric(), STAGE, T);
  const first = stepResultWorkflow(dir, numeric().id, STEP, 4, T + 1);
  cancelJob(dir, first.jobs[0].jobId, T + 2);
  const view = inspectResultWorkflow(dir, numeric().id, T + 3);
  assert.equal(view.counts.cancelled, 1);
  assert.equal(view.counts.blocked, 2);
  assert.equal(stepResultWorkflow(dir, numeric().id, STEP, 4, T + 4).dispatched, 0);
});

test("operator pause and emergency prohibit steps and staging without changing jobs", t => {
  const dir = fixture(t);
  stageResultWorkflow(dir, numeric(), STAGE, T);
  changeInterlock(dir, "paused", "PAUSE_ELDRITCH");
  const original = readFileSync(join(dir, "mesh-state.json"), "utf8");
  assert.throws(() => stepResultWorkflow(dir, numeric().id, STEP, 4, T + 1),/paused/);
  assert.throws(() => stageResultWorkflow(dir, textPlan(), STAGE, T + 1),/paused/);
  assert.equal(readFileSync(join(dir,"mesh-state.json"),"utf8"),original);
  changeInterlock(dir,"emergency","EMERGENCY_STOP_ELDRITCH");
  assert.throws(() => stepResultWorkflow(dir,numeric().id,STEP,4,T+2),/emergency/);
  assert.equal(inspectResultWorkflow(dir,numeric().id,T+3).counts.ready,1);
});

test("fresh Node process restarts into staged workflow without duplicate dispatch", t => {
  const dir = fixture(t);
  stageResultWorkflow(dir, numeric(), STAGE, T);
  const first=stepResultWorkflow(dir,numeric().id,STEP,4,T+1);
  const script=[
    'import {inspectResultWorkflow,stepResultWorkflow} from "./mesh-state.mjs";',
    'const dir=process.env.PHASE18_DIR;',
    'const view=inspectResultWorkflow(dir,"phase18-numeric",1700000000002);',
    'const tick=stepResultWorkflow(dir,"phase18-numeric","STEP_VERIFIED_RESULT_WORKFLOW",4,1700000000002);',
    'console.log(JSON.stringify({view,tick}));',
  ].join("\n");
  const processResult=spawnSync(process.execPath,["--input-type=module","-e",script],
    {cwd:new URL(".",import.meta.url),env:{...process.env,PHASE18_DIR:dir},timeout:12000});
  assert.equal(processResult.status,0,processResult.stderr.toString());
  const restored=JSON.parse(processResult.stdout.toString());
  assert.equal(restored.tick.dispatched,0);
  assert.equal(restored.view.nodes.find(n=>n.id==="profile").jobId,first.jobs[0].jobId);
  assert.equal(listJobs(dir).length,1);
});

test("modified bound results are detected rather than dispatched as trusted data", t => {
  const dir = fixture(t);
  provisionWorker(dir, "phase18-worker", T);
  stageResultWorkflow(dir, numeric(), STAGE, T);
  const first=stepResultWorkflow(dir,numeric().id,STEP,4,T+1);
  finishNext(dir,"phase18-worker",first.jobs[0],T+2);
  const path=join(dir,"mesh-state.json"),before=readFileSync(path,"utf8");
  const data=JSON.parse(before);
  const source=data.jobs.find(j=>j.id===first.jobs[0].jobId);
  source.result.mean=12_345;
  writeFileSync(path,JSON.stringify(data));
  assert.throws(()=>stepResultWorkflow(dir,numeric().id,STEP,4,T+4),
    /deterministic verification|result failed/);
  assert.equal(JSON.parse(readFileSync(path,"utf8")).jobs.length,1);
  writeFileSync(path,before);
  assert.equal(stepResultWorkflow(dir,numeric().id,STEP,4,T+4).dispatched,1);
});

test("workflow definition tampering, key mismatch and missing evidence fail closed", t => {
  const dir = fixture(t);
  stageResultWorkflow(dir,numeric(),STAGE,T);
  const first=stepResultWorkflow(dir,numeric().id,STEP,4,T+1);
  const path=join(dir,"mesh-state.json");
  const original=readFileSync(path,"utf8");
  for(const damage of [
    d=>{d.phase18Workflows[0].definitions.find(n=>n.id==="profile").input.samples=[90,100]},
    d=>{d.phase18Workflows[0].digest="0".repeat(64)},
    d=>{d.phase18Workflows[0].launched.profile="phase18:bad-key"},
    d=>{delete d.phase18Workflows},
  ]){
    const parsed=JSON.parse(original);damage(parsed);
    writeFileSync(path,JSON.stringify(parsed));
    assert.throws(()=>inspectResultWorkflow(dir,numeric().id,T+2),/Phase 18|workflow|compiled/i);
  }
  writeFileSync(path,original);
  assert.equal(inspectResultWorkflow(dir,numeric().id,T+2).nodes.find(n=>n.id==="profile").jobId,first.jobs[0].jobId);
});

test("CLI preview, stage, list, inspect, step use approved local JSON", t => {
  const dir=fixture(t),file=join(dir,"workflow-input.json");
  writeFileSync(file,JSON.stringify(numeric()));
  const cli=args=>spawnSync(process.execPath,["host/cli.mjs","mesh","workflow",...args],{
    cwd:new URL("..",import.meta.url),env:{...process.env,ELDRITCH_NATIVE_DATA:dir},timeout:12000});
  const preview=cli(["preview",file]);
  assert.equal(preview.status,0,preview.stderr.toString());
  assert.equal(JSON.parse(preview.stdout.toString()).readOnly,true);
  const staged=cli(["stage",file,STAGE]);
  assert.equal(staged.status,0,staged.stderr.toString());
  const stepped=cli(["step","phase18-numeric",STEP,"4"]);
  assert.equal(stepped.status,0,stepped.stderr.toString());
  assert.equal(JSON.parse(stepped.stdout.toString()).dispatched,1);
  const inspected=cli(["inspect","phase18-numeric"]);
  assert.equal(inspected.status,0,inspected.stderr.toString());
  assert.equal(JSON.parse(inspected.stdout.toString()).nodes.length,3);
  const listed=cli(["list"]);
  assert.equal(listed.status,0,listed.stderr.toString());
  assert.equal(JSON.parse(listed.stdout.toString()).workflows.length,1);
});
