// Phase 25: GPU acceleration + actual-ledger wave-mesh verification.
// No browser-only hardware claims; physical FPS must be tested on the Mac.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script, runInNewContext } from "node:vm";

const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const js=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];

test("neural UI has valid JavaScript and preserves no-login modules/actions",()=>{
 assert.ok(js);
 assert.doesNotThrow(()=>new Script(js));
 assert.equal((html.match(/data-visual="/g)||[]).length,5);
 for(const command of ["tick","enqueue","local","cycle","pause","resume","emergency"]){
  assert.match(html,new RegExp('data-command="'+command+'"'));
 }
 assert.match(html,/id="orb"/);
 assert.match(html,/id="atlas"/);
 assert.doesNotMatch(html,/id="login-form"/);
 assert.match(js,/credentials:"same-origin"/);
 assert.match(js,/scope=overview/);
 assert.match(js,/const N=1900/);
});

test("all six bar panels now use measured wave-mesh canvases, no synthetic charts",()=>{
 for(const id of ["chart-mesh","bars-jobs","chart-recovery",
   "chart-distribution","bars-sched","chart-benchmark"]){
  assert.match(html,new RegExp('id="'+id+'"'));
 }
 assert.match(js,/function renderWaveMesh\(/);
 assert.match(js,/function drawSeries\(/);
 assert.match(js,/function drawMetricCanvas\(/);
 assert.match(js,/const data=currentMetrics\(\)/);
 assert.doesNotMatch(js,/function addBars\(/);
 assert.doesNotMatch(js,/Math\.sin\(i\*\.44/);
 assert.match(js,/profile, never fake readings/);
 assert.match(js,/NO RECORDED DATA/);
 assert.match(js,/ALL MEASURED VALUES: 0/);
});

test("wireframe surface uses only measured category values and no animation timer",()=>{
 const start=js.indexOf("function renderWaveMesh(");
 const end=js.indexOf("function drawSeries(",start);
 assert.ok(start>0&&end>start);
 const source=js.slice(start,end);
 assert.doesNotMatch(source,/setInterval|requestAnimationFrame|setTimeout/);
 assert.doesNotMatch(source,/Math\.random/);
 const paint=runInNewContext(
  'const measured=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0?n:null;\n'+
  source+'\nrenderWaveMesh',
  {Math,Number,Array,String}
 );
 const calls={stroke:0,fill:0,bezier:0,labels:[]};
 const ctx={
  clearRect(){},fillText(text){calls.labels.push(text)},
  beginPath(){},moveTo(){},lineTo(){},closePath(){},
  bezierCurveTo(){calls.bezier++},stroke(){calls.stroke++},
  fill(){calls.fill++},arc(){},
  createLinearGradient(){return {addColorStop(){}}},
  save(){},restore(){}
 };
 paint(ctx,290,88,[],false);
 assert.ok(calls.labels.includes("NO RECORDED DATA"));
 const originalBezier=calls.bezier;
 paint(ctx,290,88,[
  {name:"Pending",short:"PND",value:4},
  {name:"Leased",short:"LSE",value:2},
  {name:"Done",short:"DON",value:11},
  {name:"Cancelled",short:"CAN",value:0},
 ],false);
 assert.ok(calls.stroke>=7);
 assert.ok(calls.bezier>originalBezier);
 for(const label of ["PND","LSE","DON","CAN"])assert.ok(calls.labels.includes(label));
});

test("GPU renderer uploads 1900 points with hardware shader and keeps Canvas fallback",()=>{
 assert.match(js,/function makeNeuralGPU\(/);
 assert.match(js,/getContext\("webgl"/);
 assert.match(js,/gl\.drawArrays\(gl\.POINTS/);
 assert.match(js,/gl\.drawArrays\(gl\.LINES/);
 assert.match(js,/const vertices=upload\(particleArray\)/);
 assert.match(js,/const neuralGPU=makeNeuralGPU\(\)/);
 assert.match(js,/if\(neuralGPU\?\.isAvailable\(\)\)/);
 assert.match(js,/using 2D fallback/);
 assert.match(js,/webglcontextlost/);
 assert.match(js,/function renderOrb\(/);
 assert.match(js,/function pace\(/);
 assert.match(js,/document\.hidden/);
 assert.match(js,/ResizeObserver/);
 assert.doesNotMatch(js,/requestAnimationFrame\([a-zA-Z]*drawMetricCanvas/);
});
