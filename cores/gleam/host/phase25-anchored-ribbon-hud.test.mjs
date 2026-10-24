// Read-only Phase 25 visual regression checks.
// No hardware-FPS claims; no fabricated data; no mutation of the coordinator.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script, runInNewContext } from "node:vm";
const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const code=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const exact=(x)=>typeof x==="number"&&Number.isFinite(x);

test("HUD is valid JavaScript and preserves no-login safety controls",()=>{
 assert.ok(code);
 assert.doesNotThrow(()=>new Script(code));
 for(const command of ["tick","enqueue","local","cycle","pause","resume","emergency"]){
  assert.ok(html.includes('data-command="'+command+'"'));
 }
 assert.doesNotMatch(html,/id="login-form"/);
 assert.match(code,/credentials:"same-origin"/);
 assert.equal((html.match(/data-visual="/g)||[]).length,5);
 assert.match(html,/id="orb"/);
 assert.match(html,/id="perf-mode"/);
});

test("thirty enlarged external neural guides are generated exactly once",()=>{
 const begin=code.indexOf("const braidPaths=[];");
 const end=code.indexOf("function makeNeuralGPU()",begin);
 assert.ok(begin>0&&end>begin);
 const snippet=code.slice(begin,end)
  .replace(/\/\/ Hardware-accelerated neural field[\s\S]*$/,"");
 const paths=runInNewContext(snippet+"\nbraidPaths",{Math,Float32Array});
 assert.equal(paths.length,30);
 for(const item of paths){
  assert.ok([0,1,2].includes(item.family));
  assert.equal(item.coordinates.length,291);
  for(let i=0;i<291;i++)assert.ok(exact(item.coordinates[i]));
 }
 for(const group of [0,1,2]){
  assert.equal(paths.filter(p=>p.family===group).length,10);
 }
 assert.match(code,/const braidLinesGPU=upload\(braidLines\)/);
 assert.match(code,/const braidDotsGPU=upload\(braidDots\)/);
 assert.match(code,/gl\.drawArrays\(gl\.LINES,0,braidLinesGPU\.count\)/);
 assert.match(code,/gl\.drawArrays\(gl\.POINTS,0,braidDotsGPU\.count\)/);
});

test("sphere stays position-anchored while throttled internal motion runs",()=>{
 const start=code.indexOf("function paint(t){");
 const end=code.indexOf("function startPainting(){",start);
 assert.ok(start>0 && end>start);
 const paint=code.slice(start,end);
 assert.match(paint,/requestAnimationFrame\(paint\)/);
 assert.match(paint,/t-lastFrame>=1000\/pace\(\)/);
 assert.doesNotMatch(paint,/yaw\s*\+=/);
 assert.match(paint,/renderOrb\(t\)/);
 assert.match(paint,/if\(!reduced\)/);
 assert.match(code,/document\.hidden/);
 assert.match(code,/const neuralGPU=makeNeuralGPU\(\)/);
 assert.match(code,/using 2D fallback/);
});

test("larger centered layout contains 14 real-data wave-mesh chart panels",()=>{
 const ids=[
  "chart-mesh","bars-jobs","chart-recovery","chart-distribution",
  "bars-sched","chart-benchmark","chart-identity","chart-workers",
  "chart-routing","chart-capacity","chart-health","chart-events",
  "chart-memory","chart-workflows"
 ];
 ids.forEach(id=>assert.ok(html.includes('id="'+id+'"'),"missing "+id));
 assert.match(html,/OBSIDIAN CONTROL/);
 assert.match(html,/\.stage\{display:grid/);
 assert.match(html,/\.telemetry-grid\{display:grid/);
 assert.match(code,/function renderWaveMesh\(/);
 assert.match(code,/function drawRealCharts\(/);
 assert.match(code,/NO RECORDED DATA/);
 assert.match(code,/ALL MEASURED VALUES: 0/);
 assert.match(code,/const history=read\("events"\)/);
 assert.match(code,/const ms=read\("memory"\)/);
 assert.doesNotMatch(code,/function addBars\(/);
 assert.doesNotMatch(code,/Math\.random/);
});

test("source geometry is decorative while recorded highlights are real",()=>{
 assert.match(code,/const N=1900/);
 assert.match(code,/const braidPaths=\[\]/);
 assert.match(html,/NEURAL BRIDGES/);
 assert.match(html,/PROCEDURAL GUIDES ARE DECORATIVE/);
 assert.match(code,/addMarkers\(workers,"worker"/);
 assert.match(code,/addMarkers\(jobs,"job"/);
 assert.match(code,/addMarkers\(events,"event"/);
 assert.match(code,/neuralGPU\.updateMarkers\(realMarkers\)/);
 assert.match(code,/neuralGPU\.updateSignals\(liveBridges\)/);
});
