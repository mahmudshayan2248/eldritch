// Phase 25 local control plane — real HTTP, auth, live bounded data and UI syntax.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { randomBytes } from "node:crypto";
import { serve } from "./cli.mjs";
import { birth } from "./runtime.mjs";
import { provisionWorker, listJobs } from "./mesh-state.mjs";
import { commandCenterSnapshot } from "./phase25-console.mjs";

test("neural UI is valid self-contained JavaScript and includes real interface hooks",()=>{
  const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
  assert.match(html,/<!doctype html>/i);
  assert.match(html,/id="orb"/);
  assert.doesNotMatch(html,/id="login-form"/);
  assert.doesNotMatch(html,/id="gate"/);
  assert.doesNotMatch(html,/Bearer \+"\+token/);
  assert.match(html,/credentials:"same-origin"/);
  assert.match(html,/id="event-stream"/);
  assert.match(html,/data-command="emergency"/);
  assert.match(html,/data-module="workflows"/);
  assert.match(html,/Math\.cos/);
  assert.doesNotMatch(html,/<script[^>]+src=/i);
  assert.doesNotMatch(html,/https?:\/\/(cdn|unpkg|cdnjs)/i);
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length,1);
  assert.doesNotThrow(()=>new Script(scripts[0][1]));
});

test("snapshot reports genuine runtime state and never fabricates missing module records",t=>{
  const dir=mkdtempSync(join(tmpdir(),"eldritch-ui-snapshot-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  birth(dir);
  const data=commandCenterSnapshot(dir);
  assert.equal(data.product,"ELDRITCH");
  assert.equal(data.phase,25);
  assert.equal(data.readOnly,true);
  assert.equal(data.visualModel,"decorative-simulation-over-real-telemetry");
  assert.ok(Object.keys(data.sections).length>=25);
  assert.equal(data.sections.identity.data.eventCount,0);
  assert.equal(data.sections.interlock.data.mode,"running");
  assert.equal(data.sections.jobs.data.length,0);
  assert.equal(data.sections.workers.data.length,0);
  for(const section of Object.values(data.sections)){
    assert.equal(typeof section.available,"boolean");
    if(section.available)assert.ok(Object.hasOwn(section,"data"));
    else assert.ok(typeof section.error==="string"&&section.error.length>0);
  }
});

test("localhost UI serves unauthenticated shell but requires scoped bearer for every state/action",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"eldritch-ui-http-"));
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
  provisionWorker(dir,"ui-worker");
  const server=serve();
  t.after(()=>server.close());
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const api=(path,payload,authorized=true)=>fetch(base+path,{
    method:payload===undefined?"GET":"POST",
    headers:{
      ...(authorized?{"Authorization":"Bearer "+token}:{}),
      ...(payload===undefined?{}:{"content-type":"application/json"}),
    },
    ...(payload===undefined?{}:{body:JSON.stringify(payload)}),
  });
  const shell=await api("/");
  assert.equal(shell.status,200);
  assert.match(shell.headers.get("content-security-policy"),/connect-src 'self'/);
  assert.match(shell.headers.get("cache-control"),/no-store/);
  const html=await shell.text();
  assert.match(html,/id="orb"/);
   assert.doesNotMatch(html,/class="core-sigil"/);
  assert.equal(html.includes(token),false);
  const unauth=await api("/api/v1/console/snapshot",undefined,false);
  assert.equal(unauth.status,401);
  const denied=await api("/api/v1/console/action",{command:"tick"},false);
  assert.equal(denied.status,401);
  const got=await api("/api/v1/console/snapshot");
  assert.equal(got.status,200);
  const result=(await got.json()).data;
  assert.equal(result.sections.workers.data.length,1);
  assert.equal(result.sections.jobs.data.length,0);
  const invalid=await api("/api/v1/console/action",{command:"exec",shell:"echo hello"});
  assert.equal(invalid.status,400);
  const created=await api("/api/v1/console/action",
    {command:"enqueue-numbers",input:"1,3,5,7"});
  assert.equal(created.status,200);
  assert.equal((await created.json()).data.job.state,"pending");
  assert.equal(listJobs(dir).length,1);
  const done=await api("/api/v1/console/action",
    {command:"local-once",workerId:"ui-worker"});
  assert.equal(done.status,200);
  assert.equal((await done.json()).data.completed,true);
  assert.equal(listJobs(dir)[0].state,"done");
  const wrong=await api("/api/v1/console/action",
    {command:"emergency",acknowledgement:"WRONG"});
  assert.equal(wrong.status,400);
  const stopped=await api("/api/v1/console/action",
    {command:"pause",acknowledgement:"PAUSE_ELDRITCH"});
  assert.equal(stopped.status,200);
  const halted=await api("/api/v1/console/snapshot");
  assert.equal((await halted.json()).data.sections.interlock.data.mode,"paused");
  const blocked=await api("/api/v1/console/action",
    {command:"enqueue-text",input:"paused should block"});
  assert.equal(blocked.status,423);
  assert.equal(listJobs(dir).length,1);
});
