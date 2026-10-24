// Phase 25 performance guardrails: actual API parity, lazy reads and UI syntax.
// No synthetic benchmark claims; browser FPS still depends on the user's Mac.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { birth } from "./runtime.mjs";
import { serve } from "./cli.mjs";
import {
  commandCenterSnapshot, commandCenterModule, CONSOLE_OVERVIEW_MODULES,
} from "./phase25-console.mjs";

test("all existing modules stay available and fast scope only reads overview",t=>{
 const dir=mkdtempSync(join(tmpdir(),"eldritch-perf-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 birth(dir);
 const overview=commandCenterSnapshot(dir,"overview");
 const full=commandCenterSnapshot(dir);
 assert.equal(overview.scope,"overview");
 assert.equal(full.scope,"full");
 assert.equal(overview.sections.identity.data.identity,
  full.sections.identity.data.identity);
 assert.equal(overview.sections.interlock.data.mode,"running");
 assert.deepEqual(Object.keys(overview.sections),[...CONSOLE_OVERVIEW_MODULES]);
 assert.ok(Object.keys(full.sections).length>=28);
 for(const module of Object.keys(overview.sections)){
  assert.ok(Object.hasOwn(full.sections,module));
 }
 assert.equal(Object.hasOwn(overview.sections,"meshAudit"),false);
 const audit=commandCenterModule(dir,"meshAudit");
 assert.equal(audit.name,"meshAudit");
 assert.equal(audit.available,true);
 assert.ok(Array.isArray(audit.data));
 const id=commandCenterModule(dir,"identity");
 assert.equal(id.available,true);
 assert.equal(id.data.identity,overview.sections.identity.data.identity);
 assert.throws(()=>commandCenterSnapshot(dir,"private"),/Unsupported/);
 for(const name of ["constructor","__proto__","not-a-module",null]){
  assert.throws(()=>commandCenterModule(dir,name),/Unknown/);
 }
});

test("optimized neural UI retains 1900-point source, five modes and safety controls",()=>{
 const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
 const source=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(source);
 assert.doesNotThrow(()=>new Script(source));
 assert.match(source,/const N=1900/);
 assert.match(source,/Float32Array/);
 assert.match(source,/renderMode==="ECO"/);
 assert.match(source,/requestAnimationFrame\(paint\)/);
 assert.match(source,/visibilitychange/);
 assert.match(source,/ResizeObserver/);
 assert.match(source,/scope=overview/);
 assert.match(source,/console\/module\?name=/);
 assert.match(source,/shadowBlur=0/);
 assert.doesNotMatch(source,/setTimeout\(draw,200\)/);
 assert.doesNotMatch(source,/setTimeout\(update,70\)/);
 for(const action of ["emergency","pause","resume","enqueue","local"]){
  assert.ok(html.includes('data-command="'+action+'"'));
 }
 assert.equal((html.match(/data-visual="/g)||[]).length,5);
 assert.match(html,/id="perf-mode"/);
 assert.match(html,/id="atlas"/);
});

test("authenticated scoped HTTP reads preserve bearer gate and all controls",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"eldritch-perf-api-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const original={...process.env};
 t.after(()=>{process.env=original;});
 const token=randomBytes(32).toString("hex");
 delete process.env.PORT;
 process.env.ELDRITCH_NATIVE_DATA=dir;
 process.env.ELDRITCH_NATIVE_HOST="127.0.0.1";
 process.env.ELDRITCH_NATIVE_WEB_MODE="0";
 process.env.ELDRITCH_NATIVE_PORT="0";
 process.env.ELDRITCH_NATIVE_TOKEN=token;
 birth(dir);
 const server=serve();
 t.after(()=>server.close());
 await once(server,"listening");
 const base="http://127.0.0.1:"+server.address().port;
 const request=(path,authorized=true)=>fetch(base+path,{
  headers:authorized?{Authorization:"Bearer "+token}:{},
 });
 for(const path of ["/api/v1/console/snapshot?scope=overview",
   "/api/v1/console/module?name=meshAudit"]){
  assert.equal((await request(path,false)).status,401);
 }
 const fast=await request("/api/v1/console/snapshot?scope=overview");
 assert.equal(fast.status,200);
 const payload=(await fast.json()).data;
 assert.equal(Object.keys(payload.sections).length,CONSOLE_OVERVIEW_MODULES.length);
 assert.equal(payload.sections.interlock.data.mode,"running");
 const lazy=await request("/api/v1/console/module?name=meshAudit");
 assert.equal(lazy.status,200);
 assert.equal((await lazy.json()).data.name,"meshAudit");
 const bad=await request("/api/v1/console/module?name=__proto__");
 assert.equal(bad.status,400);
 const root=await request("/");
 assert.equal(root.status,200);
 const doc=await root.text();
 assert.match(doc,/id="perf-mode"/);
 assert.equal(doc.includes(token),false);
 const legacy=await request("/api/v1/console/snapshot");
 assert.equal(legacy.status,200);
 assert.ok(Object.keys((await legacy.json()).data.sections).length>=28);
});
