import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {birth,recordSignal} from "./runtime.mjs";
import {validateRules,plan,select} from "./behavior.mjs";
import {installRules,schedule,tasks,approve,execute} from "./behavior-runtime.mjs";
const a={id:"observe",on:"discovery",action:"observe",priority:90,cost:2,dependsOn:[],approval:false};
const b={id:"review",on:"discovery",action:"review",priority:70,cost:3,dependsOn:["observe"],approval:true};
test("rejects invalid actions and cyclic rules",()=>{
 assert.throws(()=>validateRules([{...a,action:"shell"}]));
 assert.throws(()=>validateRules([{...a,dependsOn:["review"]},{...b,dependsOn:["observe"]}]));
});
test("priority, dependencies, budget and approval gates",()=>{
 const e={id:"e1",seq:1,kind:"discovery"};
 const q=plan([a,b],[e]);
 assert.equal(q.length,2);
 assert.equal(select(q,20).selected.length,1);
 assert.equal(select(q,1).selected.length,0);
 assert.equal(q[1].state,"awaiting_approval");
});
test("durable deterministic task queue survives restarts and never duplicates",t=>{
 const dir=mkdtempSync(join(tmpdir(),"eldritch-behavior-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 birth(dir);installRules(dir,[a,b]);recordSignal("discovery",1,{directory:dir});
 assert.equal(schedule(dir).created,2);
 assert.equal(schedule(dir).created,0);
 assert.equal(execute(dir,2).executed,1);
 assert.equal(execute(dir,20).executed,0);
 const waiting=tasks(dir).find(x=>x.ruleId==="review");
 approve(dir,waiting.key);
 assert.equal(execute(dir,20).executed,1);
 assert.equal(tasks(dir).filter(x=>x.state==="done").length,2);
 assert.throws(()=>approve(dir,waiting.key));
});
