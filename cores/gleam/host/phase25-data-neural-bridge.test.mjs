// Real-data exterior neural fan. Geometry tests use isolated fixtures; the
// browser itself reads only authenticated coordinator records (no demo data).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext, Script } from "node:vm";

const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
const code=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];

test("preserve untouched sphere, Obsidian layout, 14 measured charts and safety",()=>{
 assert.ok(code);
 assert.doesNotThrow(()=>new Script(code));
 assert.equal([...html.matchAll(/id="orb"/g)].length,1);
 assert.match(code,/const N=1900/);
 assert.doesNotMatch(html,/class="core-sigil"/);
 assert.match(html,/OBSIDIAN CONTROL \/ NATIVE SYSTEM/);
 for(const action of ["tick","enqueue","local","cycle","pause","resume","emergency"])
  assert.match(html,new RegExp('data-command="'+action+'"'));
 assert.doesNotMatch(html,/id="login-form"/);
 assert.match(code,/credentials:"same-origin"/);
 for(const id of ["chart-mesh","bars-jobs","chart-recovery","chart-distribution",
  "bars-sched","chart-benchmark","chart-identity","chart-workers",
  "chart-routing","chart-capacity","chart-health","chart-events",
  "chart-memory","chart-workflows"]){
  assert.ok(html.includes('id="'+id+'"'),id);
 }
});

test("larger exterior guide structure reaches the same unit sphere surface",()=>{
 const begin=code.indexOf("const outerColors=");
 const end=code.indexOf("// Hardware-accelerated neural field",begin);
 assert.ok(begin>0&&end>begin);
 const blob=code.slice(begin,end);
 const source=new Float32Array(1900*3);
 // Fixture indexes are specifically tied to a real record structure.
 for(const i of [7,17,35]) {
  source[i*3]=.3;source[i*3+1]=.4;
  source[i*3+2]=Math.sqrt(.75);
 }
 const result=runInNewContext(
  "const source=INPUT; const GOLD=2.399963229728653;"+
  blob+"\n({outerColors,braidPaths,buildSignalBridges})",
  {INPUT:source,Float32Array,Math}
 );
 assert.equal(result.outerColors.length,3);
 assert.ok(result.outerColors.some(x=>/ff/.test(x)));
 assert.equal(result.braidPaths.length,30);
 for(const path of result.braidPaths){
  const p=path.coordinates;
  assert.equal(p.length,291);
  const start=Math.hypot(p[0],p[1],p[2]);
  const endR=Math.hypot(...p.slice(-3));
  assert.ok(start>1.05,"every guide must start OUTSIDE the sphere");
  assert.ok(Math.abs(endR-1)<.00003,"guide must touch sphere surface");
  assert.ok([...p].every(Number.isFinite));
 }
 const samples=[
  {point:7,kind:"event",label:"evt-07"},
  {point:17,kind:"worker",label:"worker-a"},
  {point:35,kind:"job",label:"job-35"}
 ];
 assert.equal(result.buildSignalBridges([]).length,0,
  "no real records means no observed signal bridges");
 const links=result.buildSignalBridges(samples);
 assert.equal(links.length,samples.length);
 for(let i=0;i<samples.length;i++){
  assert.equal(links[i].id,samples[i].label);
  const p=links[i].coordinates;
  assert.ok(Math.hypot(p[0],p[1],p[2])>1.05);
  const target=[source[samples[i].point*3],
   source[samples[i].point*3+1],source[samples[i].point*3+2]];
  for(let j=0;j<3;j++)assert.ok(Math.abs(p[p.length-3+j]-target[j])<.000001);
 }
});

test("WebGL guide, data fibers and cloud use independent warmer palette",()=>{
 assert.match(code,/"uniform float uPalette;"/);
 assert.match(code,/"uniform float uSignal;"/);
 assert.match(code,/if\(uPalette>0\.5\)/);
 assert.match(code,/gl\.uniform1f\(uniforms\.uPalette,0\.0\); \/\/ original sphere colors preserved/);
 assert.match(code,/gl\.uniform1f\(uniforms\.uPalette,1\.0\); \/\/ warm exterior jade/);
 assert.match(code,/gl\.uniform1f\(uniforms\.uMotion,3\.0\); \/\/ real-record exterior-to-core fibers/);
 assert.match(code,/gl\.drawArrays\(gl\.LINES,0,signalLines\.count\)/);
 assert.match(code,/gl\.drawArrays\(gl\.POINTS,0,signalCloud\.count\)/);
 assert.match(code,/gl\.bufferData\(gl\.ARRAY_BUFFER,new Float32Array\(lines\),gl\.DYNAMIC_DRAW\)/);
 assert.match(code,/gl\.bufferData\(gl\.ARRAY_BUFFER,new Float32Array\(cloud\),gl\.DYNAMIC_DRAW\)/);
 assert.match(code,/Math\.log1p\(paths\.length\)\/Math\.log\(161\)/);
 assert.match(code,/gl\.uniform1f\(uniforms\.uSignal,actualActivity\)/);
 assert.match(code,/p=mix\(attached,p\+wave/);
});

test("live sources drive fibers; rendering stays bounded and suspends when hidden",()=>{
 for(const kind of ["workers","jobs","events","flows"])
  assert.match(code,new RegExp('addMarkers\\('+kind+','));
 assert.match(code,/addMarkers\(read\("memories"\),"memory"/);
 assert.match(code,/liveBridges=buildSignalBridges\(realMarkers\)/);
 assert.match(code,/neuralGPU\.updateSignals\(liveBridges\)/);
 assert.match(code,/const max=Math\.min\(160,records\.length\)/);
 assert.match(code,/for\(const path of paths\.slice\(0,160\)\)/);
 assert.match(code,/renderMode==="ECO"\?14:renderMode==="HIGH"\?64:32/);
 assert.match(code,/if\(document\.hidden\|\|!visualVisible\)return/);
 assert.match(code,/cancelAnimationFrame\(rafId\)/);
 assert.match(code,/if\(!reduced\) rafId=requestAnimationFrame\(paint\)/);
 assert.match(code,/webglcontextlost/);
 assert.doesNotMatch(code,/Math\.random/);
 assert.match(html,/id="bridge-count"/);
});
