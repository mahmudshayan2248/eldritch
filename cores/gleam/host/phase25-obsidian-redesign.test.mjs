// Obsidian UI overhaul: assert DOM fidelity and zero changes to neural core.
// No browser FPS claims and no writes to operational state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const script=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];

test("new observatory is structurally distinct and JavaScript-valid",()=>{
 assert.ok(script);
 assert.doesNotThrow(()=>new Script(script));
 assert.match(html,/OBSIDIAN CONTROL \/ NATIVE SYSTEM/);
 assert.match(html,/class="brand-lockup"/);
 assert.match(html,/class="status-bar"/);
 assert.match(html,/class="stage"/);
 assert.match(html,/class="stage-side left"/);
 assert.match(html,/class="stage-side right"/);
 assert.match(html,/class="telemetry-deck"/);
 assert.match(html,/class="telemetry-grid"/);
 assert.match(html,/class="section-lead"/);
 assert.match(html,/class="visual-heading"/);
 assert.doesNotMatch(html,/class="rail"/);
 assert.doesNotMatch(html,/class="lower"/);
 assert.doesNotMatch(html,/id="login-form"/);
 assert.match(html,/<meta name="viewport"/);
});

test("every existing live module, ID, graph and safety command appears once",()=>{
 const modules=[
  "identity","mesh","workers","jobs","workflows","recovery",
  "events","health","doctor","routing","capacity","distribution",
  "scheduler","benchmark","memory","interlock"
 ];
 for(const name of modules){
  // Match actual section elements, excluding intentional CSS attribute selectors.
  const occurrences=[...html.matchAll(new RegExp('<section class="panel[^"]*" data-module="'+name+'"','g'))];
  assert.equal(occurrences.length,1,"Module "+name+" should occur exactly once");
 }
 const chartIds=[
  "chart-mesh","bars-jobs","chart-recovery","chart-distribution",
  "bars-sched","chart-benchmark","chart-identity","chart-workers",
  "chart-routing","chart-capacity","chart-health","chart-events",
  "chart-memory","chart-workflows"
 ];
 for(const id of chartIds)assert.equal(
  [...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
 for(const id of [
  "orb","perf-mode","atlas","entity-short","event-count","worker-count",
  "mesh-count","jobs-total","wf-count","recovery-state",
  "health-condition","capacity-count","safety-mode","drawer","conn",
  "event-stream","mini-identity","mini-routing"
 ])assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
 for(const action of ["tick","enqueue","local","cycle","pause","resume","emergency"]){
  assert.equal([...html.matchAll(new RegExp('data-command="'+action+'"','g'))].length,1,action);
 }
 assert.equal([...html.matchAll(/data-visual="/g)].length,5);
 assert.match(script,/function display\(\)/);
 assert.match(script,/function drawRealCharts\(\)/);
 assert.match(script,/function renderWaveMesh\(/);
 assert.match(script,/credentials:"same-origin"/);
});

test("existing sphere, genuine telemetry and motion are preserved",()=>{
 assert.equal([...html.matchAll(/<section class="orb-shell">/g)].length,1);
 assert.match(script,/const N=1900/);
 assert.match(script,/const braidPaths=\[\]/);
 assert.match(script,/function makeNeuralGPU\(\)/);
 assert.match(script,/function renderOrb\(time\)/);
 assert.match(script,/gl\.uniform1f\(uniforms\.uTime,time\*\.001\)/);
 assert.match(script,/uMotion>1\.5/);
 assert.match(script,/function paint\(t\)/);
 assert.match(script,/function loadModule\(/);
 assert.match(script,/scope=overview/);
 assert.match(script,/NO RECORDED DATA/);
 assert.doesNotMatch(script,/Math\.random/);
 assert.doesNotMatch(html,/<script[^>]+src=/);
});

test("mobile, tablet, desktop and reduced-motion layouts exist",()=>{
 for(const breakpoint of ["1460px","1130px","760px","500px"]){
  assert.ok(html.includes("@media(max-width:"+breakpoint+")"),breakpoint);
 }
 assert.match(html,/@media\(prefers-reduced-motion:reduce\)/);
 assert.match(html,/\.telemetry-grid\{display:grid/);
 assert.match(html,/\.stage\{display:grid/);
 assert.match(html,/\.tabs\{display:grid/);
 assert.match(html,/\.orb-shell\{position:relative;isolation:isolate/);
 assert.match(html,/\.drawer\{position:fixed/);
 assert.match(html,/\.toast\{position:fixed/);
});
