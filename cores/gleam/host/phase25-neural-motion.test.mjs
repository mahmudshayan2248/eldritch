// Phase 25: bounded GPU and CPU visual motion, without runtime-data mutation.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html = readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const inline = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];

test("real-control UI still parses, and retains all 14 data-driven charts",()=>{
 assert.ok(inline);
 assert.doesNotThrow(()=>new Script(inline));
 assert.match(html,/id="orb"/);
 assert.match(html,/id="perf-mode"/);
 assert.doesNotMatch(html,/id="login-form"/);
 assert.match(inline,/credentials:"same-origin"/);
 assert.equal((html.match(/data-visual="/g)||[]).length,5);
 for(const command of ["tick","enqueue","local","cycle","pause","resume","emergency"]){
  assert.ok(html.includes('data-command="'+command+'"'));
 }
 for(const id of ["chart-mesh","bars-jobs","chart-recovery","chart-distribution",
  "bars-sched","chart-benchmark","chart-identity","chart-workers",
  "chart-routing","chart-capacity","chart-health","chart-events",
  "chart-memory","chart-workflows"]){
  assert.ok(html.includes('id="'+id+'"'),"missing observed-only chart "+id);
 }
 assert.match(inline,/function renderWaveMesh\(/);
 assert.match(inline,/NO RECORDED DATA/);
});

test("WebGL moves neural points, connections, and real markers in lockstep",()=>{
 assert.match(inline,/"uniform float uTime;"/);
 assert.match(inline,/"uniform float uMotion;"/);
 assert.match(inline,/uMotion>1\.5/);
 assert.match(inline,/uMotion>\.5/);
 assert.match(inline,/p=normalize\(p\+delta\*\.022\)/);
 assert.match(inline,/gl\.uniform1f\(uniforms\.uTime,time\*\.001\)/);
 assert.match(inline,/gl\.uniform1f\(uniforms\.uMotion,1\.0\); \/\/ nerve points and their links flow/);
 assert.match(inline,/gl\.uniform1f\(uniforms\.uMotion,0\.0\); \/\/ preserve exact round silhouette/);
 assert.match(inline,/gl\.uniform1f\(uniforms\.uMotion,1\.0\); \/\/ real markers track their source points/);
 assert.match(inline,/bind\(connections\);gl\.drawArrays\(gl\.LINES/);
 assert.match(inline,/bind\(vertices\);gl\.drawArrays\(gl\.POINTS/);
 assert.match(inline,/bind\(markers\);gl\.drawArrays\(gl\.POINTS/);
});

test("braided ribbons change their own shape, independent of center location",()=>{
 assert.match(inline,/const braidPaths=\[\]/);
 assert.match(inline,/breathe=\.033\*sin\(uTime\*\.75/);
 assert.match(inline,/fold=\.022\*sin\(uTime\*\.49/);
 assert.match(inline,/twist=\.035\*sin\(uTime\*\.41/);
 assert.match(inline,/gl\.uniform1f\(uniforms\.uMotion,2\.0\); \/\/ enlarged outer neural guides/);
 assert.match(inline,/bind\(braidLinesGPU\);gl\.drawArrays\(gl\.LINES/);
 assert.match(inline,/bind\(braidDotsGPU\);gl\.drawArrays\(gl\.POINTS/);
 assert.doesNotMatch(inline,/Math\.random/);
});

test("CPU fallback matches gentle motion without changing sphere radius",()=>{
 assert.match(inline,/const norm=1\/Math\.hypot\(x0\+dx,y0\+dy,z0\+dz\)/);
 assert.match(inline,/const x=\(x0\+dx\)\*norm,y=\(y0\+dy\)\*norm,z=\(z0\+dz\)\*norm/);
 assert.match(inline,/const swell=1\+\.033\*Math\.sin/);
 assert.match(inline,/const twist=\.035\*Math\.sin/);
 for(let i=0;i<32;i++){
  const y0=1-2*(i+.5)/32,z0=Math.sin(i*2.39996)*Math.sqrt(1-y0*y0);
  const x0=Math.cos(i*2.39996)*Math.sqrt(1-y0*y0);
  let previous;
  for(const t of [0,1.5,3.25]){
   const dx=.022*Math.sin(t*.83+y0*7+z0*2.1);
   const dy=.022*Math.sin(t*.7+x0*7+z0*2);
   const dz=.022*Math.sin(t*.76+x0*2+y0*7);
   const norm=1/Math.hypot(x0+dx,y0+dy,z0+dz);
   const p=[(x0+dx)*norm,(y0+dy)*norm,(z0+dz)*norm];
   assert.ok(Math.abs(Math.hypot(...p)-1)<1e-10);
   if(previous && i%4===0) assert.ok(p.some((x,j)=>Math.abs(x-previous[j])>1e-5));
   previous=p;
  }
 }
});

test("animation runs at bounded FPS, stops when hidden, honors reduced motion",()=>{
 const start=inline.indexOf("function pace(){");
 const end=inline.indexOf("canvas.addEventListener(\"pointerdown\"",start);
 const snippet=inline.slice(start,end);
 assert.ok(start>0&&end>start);
 assert.match(snippet,/renderMode==="ECO"\)return 14/);
 assert.match(snippet,/renderMode==="ECO"\)return 8/);
 assert.match(snippet,/if\(reduced\)return 1/);
 assert.match(snippet,/t-lastFrame>=1000\/pace\(\)/);
 assert.match(snippet,/if\(!reduced\) rafId=requestAnimationFrame\(paint\)/);
 assert.match(snippet,/if\(document\.hidden\|\|!visualVisible\)return/);
 assert.doesNotMatch(snippet,/yaw\s*\+=/);
 assert.match(inline,/cancelAnimationFrame\(rafId\)/);
 assert.match(inline,/document\.addEventListener\("visibilitychange"/);
 assert.match(inline,/webglcontextlost/);
});
