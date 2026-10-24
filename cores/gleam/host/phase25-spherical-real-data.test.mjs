// Phase 25 spherical HUD: mathematically exact surface + no synthetic telemetry.
// These tests leave all prior runtime tests and safety boundaries untouched.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script, runInNewContext } from "node:vm";

const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const inline=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const approx=(a,b,eps=0.000004)=>Math.abs(a-b)<=eps;

test("sphere UI parses with original controls, 5 views, authentication and no CDN",()=>{
 assert.ok(inline);
 assert.doesNotThrow(()=>new Script(inline));
 assert.equal((html.match(/data-visual="/g)||[]).length,5);
 assert.match(html,/id="perf-mode"/);
 assert.match(html,/id="orb"/);
 assert.match(html,/id="atlas"/);
 assert.match(html,/data-command="emergency"/);
 assert.match(inline,/scope=overview/);
 assert.match(inline,/console\/module\?name=/);
 assert.match(inline,/requestAnimationFrame\(paint\)/);
 assert.doesNotMatch(html,/<script[^>]+src=/);
});

test("all 30 neural filament curves lie exactly on a unit sphere, not a cylinder",()=>{
 const begin=inline.indexOf("const laces=[];");
 const end=inline.indexOf("let yaw=",begin);
 assert.ok(begin>0 && end>begin);
 const code="const GOLD=2.399963229728653;\n"+
   inline.slice(begin,end)+"\nlaces;";
 const laces=runInNewContext(code,{Math,Float32Array});
 assert.equal(laces.length,30);
 for(const lace of laces){
  assert.equal(lace.length,97*3);
  for(let i=0;i<lace.length;i+=3){
   const x=lace[i],y=lace[i+1],z=lace[i+2];
   assert.ok(approx(x*x+y*y+z*z,1),
     "filament vertex must stay on radius-one sphere");
  }
  assert.ok(approx(lace[0],lace[lace.length-3]));
  assert.ok(approx(lace[1],lace[lace.length-2]));
  assert.ok(approx(lace[2],lace[lace.length-1]));
 }
});

test("orthographic projection preserves a round silhouette under arbitrary rotation",()=>{
 const begin=inline.indexOf("function pointProjection(");
 const end=inline.indexOf("function renderOrb(",begin);
 assert.ok(begin>0 && end>begin);
 const code=inline.slice(begin,end)+"\npointProjection";
 const project=runInNewContext(code,{Math});
 const angles=[0,.2,.7,1.4,3.1];
 const R=300,cx=430,cy=360;
 for(const yaw of angles)for(const pitch of angles){
  const co=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  for(let i=0;i<64;i++){
   // projected unit circle boundary: a circle lying in the camera's X/Y plane
   const theta=i/64*Math.PI*2;
   const cameraX=Math.cos(theta),cameraY=Math.sin(theta);
   const x=cameraX*co+cameraY*sp*sy;
   const y=cameraY*cp;
   const z=cameraX*sy-cameraY*sp*co;
   const [px,py]=project(x,y,z,co,sy,cp,sp,cx,cy,R);
   assert.ok(approx(Math.hypot(px-cx,py-cy),R,0.002),
     "sphere silhouette must project to a circular boundary");
  }
 }
 assert.doesNotMatch(inline,/radius=R\*\(2\.9\/\(2\.9-depth\*\.34\)\)/);
 assert.doesNotMatch(inline,/rad=1-lat\*\.13/);
});

test("dashboard never shows synthetic bar values or wave charts as metrics",()=>{
 for(const id of ["chart-mesh","chart-recovery","chart-distribution","chart-benchmark",
  "bars-jobs","bars-sched"]){
  assert.match(html,new RegExp('id="'+id+'"'));
 }
 assert.match(inline,/function drawSeries\(/);
 assert.match(inline,/function currentMetrics\(/);
 assert.match(inline,/function drawRealCharts\(/);
 assert.match(inline,/function drawMetricCanvas\(/);
 assert.match(inline,/realMarkers/);
 assert.match(inline,/addMarkers\(workers/);
 assert.match(inline,/addMarkers\(events/);
 assert.match(inline,/value:1 \/\/ Each real ledger event/);
 assert.match(inline,/BENCHMARK NOT RUN/);
 assert.match(inline,/NO RECORDED DATA/);
 assert.doesNotMatch(html,/<div class="ghostline"><svg/);
 assert.doesNotMatch(inline,/function addBars\(/);
 assert.doesNotMatch(inline,/setTimeout\(draw,200\)/);
 assert.doesNotMatch(inline,/for\(let line=0;line<12;line\+\+\)/);
});

test("new Obsidian layout remains readable while preserving exact neural canvas",()=>{
 assert.match(html,/OBSIDIAN CONTROL/);
 assert.match(html,/\.stage\{display:grid/);
 assert.match(html,/\.telemetry-grid\{display:grid/);
 assert.match(html,/font:14px\/1\.5/);
 assert.match(html,/\.panel-head\{display:flex/);
 assert.match(html,/\.core-sigil \.logo\{font:/);
 assert.match(html,/\.drawer pre\{/);
 assert.match(html,/\.orb-shell\{position:relative;isolation:isolate/);
});
