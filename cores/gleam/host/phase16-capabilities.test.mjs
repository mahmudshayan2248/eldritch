// Executable Phase 16 contracts and deterministic planning tests.
// No network, persistence writes, model calls, or unauthorized side effects.
import test from "node:test";
import assert from "node:assert/strict";
import { compileRecordSchema,validateRecord,fingerprintRecord,diffRecords } from "./phase16-record-schema.mjs";
import { compilePlan,verifyCompiledPlan,replayPlan,nextRunnable,ACTIONS } from "./phase16-plan-compiler.mjs";
import { meshContracts } from "./phase16-contracts/mesh.mjs";
import { recoveryContracts } from "./phase16-contracts/recovery.mjs";
import { planningContracts } from "./phase16-contracts/planning.mjs";
import { memoryContracts } from "./phase16-contracts/memory.mjs";
import { securityContracts } from "./phase16-contracts/security.mjs";
import { networkContracts } from "./phase16-contracts/network.mjs";
import { operationsContracts } from "./phase16-contracts/operations.mjs";
import { intelligenceContracts } from "./phase16-contracts/intelligence.mjs";
const groups={mesh:meshContracts,recovery:recoveryContracts,planning:planningContracts,
  memory:memoryContracts,security:securityContracts,network:networkContracts,
  operations:operationsContracts,intelligence:intelligenceContracts};
const bare=schema=>Object.fromEntries(schema.entries.filter(f=>f.required).map(f=>[
  f.name,f.kind==="integer"?0:f.kind==="decimal"?0:f.kind==="flag"?false:
    f.kind==="enum"?f.allowed[0]:f.kind==="tags"?[]:f.kind==="timestamp"?0:""
]));
const nodes=[{id:"observe",type:"mesh_health",cost:1},
 {id:"verify",type:"journal_verify",dependsOn:["observe"],cost:2},
 {id:"analyze",type:"numeric_profile",dependsOn:["verify"],cost:3,retries:1},
 {id:"report",type:"text_analysis",dependsOn:["analyze"],cost:2}];
const h="a".repeat(64);

test("contract registry covers eight areas with eight distinct bounded contracts each",()=>{
 assert.equal(Object.keys(groups).length,8);
 const names=[];
 for(const contracts of Object.values(groups))for(const schema of Object.values(contracts)){
   names.push(schema.namespace);
   assert.equal(schema.entries.length,35);
   assert.match(schema.digest,/^[a-f0-9]{64}$/);
   assert.ok(schema.entries.some(f=>f.name==="credentialBound"));
   assert.ok(schema.entries.some(f=>f.name==="observations"));
 }
 assert.equal(names.length,64);
 assert.equal(new Set(names).size,64);
});

for(const [area,contracts] of Object.entries(groups)){
 test("canonical validation and fingerprints in "+area,()=>{
  for(const schema of Object.values(contracts)){
   const input=bare(schema);
   const result=validateRecord(schema,input);
   assert.equal(result.ok,true,JSON.stringify({schema:schema.namespace,result}));
   assert.equal(result.problems.length,0);
   const digest=fingerprintRecord(schema,input);
   assert.match(digest,/^[a-f0-9]{64}$/);
   assert.equal(fingerprintRecord(schema,{...input}),digest);
   const changed={...input,observations:1};
   const delta=diffRecords(schema,input,changed);
   assert.equal(delta.changes.length,1);
   assert.equal(delta.changes[0].field,"observations");
   assert.notEqual(delta.before,delta.after);
   const forbidden=validateRecord(schema,{...input,unexpectedExecution:"yes"});
   assert.equal(forbidden.ok,false);
   assert.ok(forbidden.problems.some(x=>x.reason==="unknown"));
  }
 });
 test("every "+area+" counter rejects overflow and negative values",()=>{
  for(const schema of Object.values(contracts)){
   const input=bare(schema);
   for(const field of schema.entries.filter(f=>f.kind==="integer")){
    assert.equal(validateRecord(schema,{...input,[field.name]:-1}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:Number.MAX_SAFE_INTEGER}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:0.5}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:NaN}).ok,false);
   }
  }
 });
 test("every "+area+" flag accepts exact booleans only",()=>{
  for(const schema of Object.values(contracts)){
   const input=bare(schema);
   for(const field of schema.entries.filter(f=>f.kind==="flag")){
    assert.equal(validateRecord(schema,{...input,[field.name]:true}).ok,true);
    assert.equal(validateRecord(schema,{...input,[field.name]:false}).ok,true);
    assert.equal(validateRecord(schema,{...input,[field.name]:"true"}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:1}).ok,false);
   }
  }
 });
 test("every "+area+" metadata field bounds UTF-8 and control characters",()=>{
  for(const schema of Object.values(contracts)){
   const input=bare(schema);
   for(const field of schema.entries.filter(f=>f.kind==="text")){
    assert.equal(validateRecord(schema,{...input,[field.name]:"x".repeat(257)}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:"bad\u0000text"}).ok,false);
    assert.equal(validateRecord(schema,{...input,[field.name]:"valid"}).ok,true);
   }
  }
 });
}

test("record schema rejects accidental unknown execution policies",()=>{
 assert.throws(()=>compileRecordSchema("bad",[{name:"command",kind:"shell",required:true}]),/Malformed/);
 assert.throws(()=>compileRecordSchema("bad",[{name:"command",kind:"text",required:true,min:5,max:2}]),/bounds/);
 assert.throws(()=>compileRecordSchema("bad",[{name:"command",kind:"flag",required:true},
  {name:"command",kind:"flag",required:true}]),/duplicate/);
});
test("compiled plan is deterministic despite input node ordering",()=>{
 const a=compilePlan({id:"phase16-plan",nodes});
 const b=compilePlan({id:"phase16-plan",nodes:[...nodes].reverse()});
 assert.deepEqual(a,b);
 assert.equal(verifyCompiledPlan(a),true);
 assert.equal(a.order.join(","),"observe,verify,analyze,report");
 assert.equal(a.totalCost,8);
 assert.equal(a.edges,3);
});
test("DAG compiler rejects cycles, unknown actions, unknown nodes and overbudget",()=>{
 assert.throws(()=>compilePlan({id:"phase16-plan",nodes:[
  {id:"aa",type:"mesh_health",dependsOn:["bb"]},
  {id:"bb",type:"mesh_health",dependsOn:["aa"]}]}),/cycle/);
 assert.throws(()=>compilePlan({id:"phase16-plan",nodes:[
  {id:"aa",type:"run_shell"}]}),/allowlisted/);
 assert.throws(()=>compilePlan({id:"phase16-plan",nodes:[
  {id:"aa",type:"mesh_health",dependsOn:["absent"]}]}),/Unknown/);
 assert.throws(()=>compilePlan({id:"phase16-plan",nodes},{maxCost:7}),/budget/);
 assert.throws(()=>compilePlan({id:"phase16-plan",nodes:[nodes[0],nodes[0]]}),/Duplicate/);
});
test("replay accepts exact transitions and enforces dependency completion",()=>{
 const plan=compilePlan({id:"phase16-plan",nodes});
 const initial=replayPlan(plan,[]);
 assert.deepEqual(nextRunnable(plan,initial),["observe"]);
 assert.throws(()=>replayPlan(plan,[{seq:1,id:"verify",kind:"start"}]),/dependency/);
 const events=[
  {seq:1,id:"observe",kind:"start"},
  {seq:2,id:"observe",kind:"complete",resultHash:h},
  {seq:3,id:"verify",kind:"start"},
  {seq:4,id:"verify",kind:"complete",resultHash:h},
  {seq:5,id:"analyze",kind:"start"},
  {seq:6,id:"analyze",kind:"fail"},
  {seq:7,id:"analyze",kind:"start"},
  {seq:8,id:"analyze",kind:"complete",resultHash:h},
  {seq:9,id:"report",kind:"start"},
  {seq:10,id:"report",kind:"complete",resultHash:h},
 ];
 const result=replayPlan(plan,events);
 assert.equal(result.done,4);
 assert.equal(result.states.analyze.attempts,2);
 assert.equal(nextRunnable(plan,result).length,0);
 assert.throws(()=>replayPlan(plan,[...events,events[9]]),/Invalid ordered/);
});
test("replay rejects phantom completion, invalid receipts and excess retries",()=>{
 const plan=compilePlan({id:"phase16-plan",nodes});
 assert.throws(()=>replayPlan(plan,[{seq:1,id:"observe",kind:"complete",resultHash:h}]),/completion/);
 assert.throws(()=>replayPlan(plan,[{seq:1,id:"observe",kind:"start"},
  {seq:2,id:"observe",kind:"complete",resultHash:"invalid"}]),/receipt/);
 assert.throws(()=>replayPlan(plan,[{seq:1,id:"observe",kind:"start"},
  {seq:2,id:"observe",kind:"fail"},
  {seq:3,id:"observe",kind:"start"}]),/start transition/);
});
test("read-only observation actions never enable raw code execution",()=>{
 assert.equal(Object.hasOwn(ACTIONS,"run_shell"),false);
 assert.equal(Object.hasOwn(ACTIONS,"fetch_url"),false);
 assert.equal(Object.hasOwn(ACTIONS,"arbitrary_js"),false);
 assert.equal(ACTIONS.mesh_health.category,"observation");
});
