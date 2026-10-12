// Deterministic, bounded, declarative behavior planner. No arbitrary code execution.
import { createHash } from "node:crypto";
const MAX_RULES=32, MAX_TASKS=256;
export const ACTIONS=new Set(["observe","review","summarize"]);
export function validateRule(r){
 if(!r||typeof r!=="object"||!/^[a-z][a-z0-9_-]{0,47}$/.test(r.id||"")||
 !["discovery","alarm","heartbeat"].includes(r.on)||!ACTIONS.has(r.action)||
 !Number.isInteger(r.priority)||r.priority<0||r.priority>100||
 !Number.isInteger(r.cost)||r.cost<1||r.cost>20||
 !Array.isArray(r.dependsOn)||r.dependsOn.length>8||
 r.dependsOn.some(x=>typeof x!=="string"||!/^[a-z][a-z0-9_-]{0,47}$/.test(x))||
 typeof r.approval!=="boolean")throw Error("Invalid declarative rule");
 return {...r,dependsOn:[...r.dependsOn]};
}
export function validateRules(rules){
 if(!Array.isArray(rules)||rules.length>MAX_RULES)throw Error("Too many rules");
 const checked=rules.map(validateRule),ids=new Set(checked.map(x=>x.id));
 if(ids.size!==checked.length)throw Error("Duplicate rule IDs");
 for(const r of checked)if(r.dependsOn.some(x=>!ids.has(x)||x===r.id))throw Error("Invalid dependency");
 const seen=new Set(),active=new Set(),byId=new Map(checked.map(x=>[x.id,x]));
 function visit(id){if(active.has(id))throw Error("Cyclic dependencies");if(seen.has(id))return;active.add(id);for(const dep of byId.get(id).dependsOn)visit(dep);active.delete(id);seen.add(id)}
 for(const r of checked)visit(r.id);
 return checked;
}
export function plan(rules,events,existing=[],limit=MAX_TASKS){
 const checked=validateRules(rules);
 if(!Array.isArray(events)||!Array.isArray(existing)||existing.length>MAX_TASKS||
 !Number.isInteger(limit)||limit<0||limit>MAX_TASKS)throw Error("Invalid planner input");
 const keys=new Set(existing.map(x=>x.key)),out=[];
 if(limit===0)return out;
 for(const event of events){
  if(!Number.isSafeInteger(event.seq)||!["discovery","alarm","heartbeat"].includes(event.kind))continue;
  for(const rule of checked){
   if(rule.on!==event.kind)continue;
   const key=createHash("sha256").update(rule.id+":"+event.id).digest("hex");
   if(keys.has(key))continue;
   keys.add(key);
   out.push({key,ruleId:rule.id,eventSeq:event.seq,action:rule.action,priority:rule.priority,
    cost:rule.cost,approval:rule.approval,dependsOn:rule.dependsOn.map(id=>createHash("sha256").update(id+":"+event.id).digest("hex")),
    state:rule.approval?"awaiting_approval":"pending",attempts:0});
   if(out.length>=limit)return out;
  }
 }
 return out;
}
export function select(tasks,budget=20){
 if(!Array.isArray(tasks)||!Number.isInteger(budget)||budget<0||budget>100)throw Error("Invalid task budget");
 const completed=new Set(tasks.filter(t=>t.state==="done").map(t=>t.key));
 let spent=0;const selected=[];
 for(const t of [...tasks].sort((a,b)=>b.priority-a.priority||a.eventSeq-b.eventSeq||a.key.localeCompare(b.key))){
  if(t.state!=="pending"||t.approval||t.cost+spent>budget||!t.dependsOn.every(x=>completed.has(x)))continue;
  selected.push(t);spent+=t.cost;
 }
 return {selected,spent,remaining:budget-spent};
}
