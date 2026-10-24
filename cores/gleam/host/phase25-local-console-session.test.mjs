// Phase 25: zero-prompt local console, preserving scoped API authentication.
// Tests run only on isolated loopback and disposable coordinator state.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Script } from "node:vm";
import { birth } from "./runtime.mjs";
import { provisionWorker } from "./mesh-state.mjs";
import { serve } from "./cli.mjs";

test("dashboard code removes credential entry and still autoloads actual telemetry",()=>{
 const html=readFileSync(new URL("./ui/command-center.html",import.meta.url),"utf8");
 assert.doesNotMatch(html,/id="login-form"/);
 assert.doesNotMatch(html,/id="gate"/);
 assert.doesNotMatch(html,/type="password"/);
 assert.doesNotMatch(html,/ESTABLISH UPLINK/);
 assert.doesNotMatch(html,/localStorage\.setItem|sessionStorage\.setItem/);
 assert.match(html,/credentials:"same-origin"/);
 assert.match(html,/void refresh\(\);\s*<\/script>/);
 assert.match(html,/id="orb"/);
 assert.match(html,/id="atlas"/);
 assert.match(html,/data-command="emergency"/);
 assert.match(html,/scope=overview/);
 const script=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(script);
 assert.doesNotThrow(()=>new Script(script));
});

test("frictionless localhost cookie is HttpOnly, host-bound and scoped only to dashboard",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"eldritch-ui-no-login-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const prior={...process.env};
 t.after(()=>{process.env=prior});
 delete process.env.PORT;
 process.env.ELDRITCH_NATIVE_DATA=dir;
 process.env.ELDRITCH_NATIVE_HOST="127.0.0.1";
 process.env.ELDRITCH_NATIVE_PORT="0";
 process.env.ELDRITCH_NATIVE_WEB_MODE="0";
 const bearer=randomBytes(32).toString("hex");
 process.env.ELDRITCH_NATIVE_TOKEN=bearer;
 birth(dir);
 const worker=provisionWorker(dir,"client-worker");
 const server=serve();
 t.after(()=>server.close());
 await once(server,"listening");
 const origin="http://127.0.0.1:"+server.address().port;
 const call=(path,{cookie,auth,method="GET",body,originHeader,headers={}}={})=>fetch(origin+path,{
  method,
  headers:{
   ...(cookie?{Cookie:cookie}:{}),
   ...(auth?{Authorization:"Bearer "+auth}:{}),
   ...(body?{"Content-Type":"application/json"}:{}),
   ...(originHeader?{Origin:originHeader}:{}),
   ...headers,
  },
  ...(body?{body:JSON.stringify(body)}:{}),
 });
 // Opening the UI silently establishes the only browser credential.
 const root=await call("/");
 assert.equal(root.status,200);
 const html=await root.text();
 assert.ok(html.includes('id="orb"'));
 assert.ok(!html.includes('class="core-sigil"'));
 assert.equal(html.includes(bearer),false);
 assert.equal(html.includes(worker.token),false);
 const setCookie=root.headers.get("set-cookie");
 assert.ok(setCookie);
 assert.match(setCookie,/eldritch_local_console=[0-9a-f]{64}/);
 assert.match(setCookie,/HttpOnly/);
 assert.match(setCookie,/SameSite=Strict/);
 assert.match(setCookie,/Path=\//);
 const cookie=setCookie.split(";")[0];
 const unauth=await call("/api/v1/console/snapshot?scope=overview");
 assert.equal(unauth.status,401);
 const bogus=await call("/api/v1/console/snapshot",{cookie:"eldritch_local_console="+"0".repeat(64)});
 assert.equal(bogus.status,401);
 const read=await call("/api/v1/console/snapshot?scope=overview",{cookie});
 assert.equal(read.status,200);
 const snap=(await read.json()).data;
 assert.equal(snap.sections.identity.available,true);
 assert.equal(snap.sections.workers.data.length,1);
 assert.equal(snap.sections.interlock.data.mode,"running");
 const lazy=await call("/api/v1/console/module?name=meshAudit",{cookie});
 assert.equal(lazy.status,200);
 const search=await call("/api/v1/console/search?q=test",{cookie});
 assert.equal(search.status,200);
 // Cookie cannot authenticate other admin API or a worker credential.
 assert.equal((await call("/api/v1/ops/status",{cookie})).status,401);
 assert.equal((await call("/api/v1/search?q=test",{cookie})).status,401);
 assert.equal((await call("/api/v1/ops/status",{auth:bearer})).status,200);
 assert.equal((await call("/api/v1/console/snapshot",{auth:bearer})).status,200);
 assert.equal((await call("/api/v1/mesh/auth-check",{
   cookie,method:"POST",body:{},headers:{"x-eldritch-worker-id":"client-worker"},
 })).status,401);
 // Browser actions are forbidden without same-origin POST provenance.
 const payload={command:"tick"};
 assert.equal((await call("/api/v1/console/action",{
  cookie,method:"POST",body:payload
 })).status,403);
 assert.equal((await call("/api/v1/console/action",{
  cookie,method:"POST",body:payload,originHeader:"https://evil.example"
 })).status,403);
 assert.equal((await call("/api/v1/console/action",{
  cookie,method:"POST",body:payload,originHeader:origin,
  headers:{"sec-fetch-site":"cross-site"}
 })).status,403);
 const accepted=await call("/api/v1/console/action",{
  cookie,method:"POST",body:payload,originHeader:origin,
  headers:{"sec-fetch-site":"same-origin"}
 });
 assert.equal(accepted.status,200);
 const after=await call("/api/v1/console/snapshot",{cookie});
 assert.equal((await after.json()).data.sections.identity.data.eventCount,1);
 // Host-header rebinding cannot bootstrap or access the local session.
 const unsafeHost="subdomain.evil.example:"+server.address().port;
 // Undici's fetch normalizes/replaces Host on some Node versions.
 // Use a real HTTP/1 request to test the actual wire-level Host header.
 const poisoned=path=>new Promise((resolve,reject)=>{
  const req=httpRequest({
   hostname:"127.0.0.1",port:server.address().port,
   path,method:"GET",headers:{Host:unsafeHost,Cookie:cookie},
  },response=>{response.resume();response.on("end",()=>resolve(response.statusCode));});
  req.on("error",reject);req.end();
 });
 assert.equal(await poisoned("/"),404);
 assert.equal(await poisoned("/api/v1/console/snapshot"),401);
});
