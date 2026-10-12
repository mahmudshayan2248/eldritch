// Persistent task ledger. Execution is restricted to local, non-consequential actions.
import {existsSync} from "node:fs";
import {join} from "node:path";
import {readJsonFile,writeAtomicJSON,withExclusive,readJournal} from "./store.mjs";
import {validateRules,plan,select} from "./behavior.mjs";
import {assertRunning} from "./resilience-state.mjs";
const rulesFile=d=>join(d,"behavior-rules.json"),tasksFile=d=>join(d,"behavior-tasks.json");
const read=(file,fallback)=>existsSync(file)?readJsonFile(file,"Behavior ledger"):fallback;
export function rules(d){return validateRules(read(rulesFile(d),[]));}
export function tasks(d){const value=read(tasksFile(d),[]);if(!Array.isArray(value)||value.length>256)throw Error("Invalid task ledger");return value;}
export function installRules(d,values){const checked=validateRules(values);return withExclusive(d,()=>{assertRunning(d,"install-rules");writeAtomicJSON(rulesFile(d),checked);return checked;});}
export function schedule(d){return withExclusive(d,()=>{assertRunning(d,"schedule-tasks");
 const previous=tasks(d),generated=plan(rules(d),readJournal(d),previous,256-previous.length);
 const next=[...previous,...generated];if(generated.length)writeAtomicJSON(tasksFile(d),next);
 return {created:generated.length,total:next.length,awaitingApproval:next.filter(x=>x.state==="awaiting_approval").length};
});}
export function approve(d,key){return withExclusive(d,()=>{assertRunning(d,"approve-task");
 const all=tasks(d),item=all.find(x=>x.key===key);
 if(!item||item.state!=="awaiting_approval")throw Error("Task is not awaiting approval");
 item.state="pending";item.approval=false;writeAtomicJSON(tasksFile(d),all);return item;
});}
export function execute(d,budget=20){return withExclusive(d,()=>{assertRunning(d,"execute-tasks");
 const all=tasks(d),chosen=select(all,budget);const results=[];
 for(const t of chosen.selected){
  // Intentionally no network writes, shell, eval, generated code or mutations.
  if(t.action==="observe"){t.result={type:"observation_requested",eventSeq:t.eventSeq};}
  else if(t.action==="review"){t.result={type:"manual_review_recorded",eventSeq:t.eventSeq};}
  else if(t.action==="summarize"){t.result={type:"event_summary",eventSeq:t.eventSeq};}
  else throw Error("Unsupported task action");
  t.state="done";t.completedAt=Date.now();results.push({key:t.key,action:t.action,ruleId:t.ruleId,result:t.result});
 }
 if(results.length)writeAtomicJSON(tasksFile(d),all);
 return {executed:results.length,spent:chosen.spent,remaining:chosen.remaining,results};
});}
