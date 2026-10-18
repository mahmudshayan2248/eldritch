// Phase 16: bounded deterministic DAG compiler for owner-approved task plans.
// Pure code: no network, filesystem, shell, model, or implicit side effects.
import { createHash } from "node:crypto";
const NAME=/^[a-z][a-z0-9_-]{1,63}$/;
const MAX_NODES=256, MAX_EDGES=2048, MAX_BYTES=65536;
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const validInt=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export const ACTIONS=Object.freeze({
  numeric_profile: Object.freeze({maxCost:8, retryable:true, category:"analysis"}),
  text_analysis: Object.freeze({maxCost:8, retryable:true, category:"analysis"}),
  journal_verify: Object.freeze({maxCost:2, retryable:false, category:"integrity"}),
  snapshot_verify: Object.freeze({maxCost:3, retryable:false, category:"integrity"}),
  mesh_health: Object.freeze({maxCost:1, retryable:false, category:"observation"}),
  recovery_plan: Object.freeze({maxCost:1, retryable:false, category:"observation"}),
  index_inspect: Object.freeze({maxCost:2, retryable:false, category:"observation"}),
  memory_search: Object.freeze({maxCost:4, retryable:true, category:"memory"}),
});
function canonical(value) {
  if(value===null||typeof value==="string"||typeof value==="boolean"||
    (typeof value==="number"&&Number.isFinite(value)))return value;
  if(Array.isArray(value))return value.map(canonical);
  if(!value||typeof value!=="object"||
     Object.getPrototypeOf(value)!==Object.prototype)throw Error("Non-JSON task payload");
  const out={};for(const k of Object.keys(value).sort()){
    if(k==="__proto__"||k==="constructor"||k==="prototype")throw Error("Unsafe payload key");
    out[k]=canonical(value[k]);
  }return out;
}
function validateNode(row){
  if(!row||typeof row!=="object"||Array.isArray(row))throw Error("Invalid task node");
  if(!NAME.test(row.id||""))throw Error("Invalid task identifier");
  if(!own(ACTIONS,row.type))throw Error("Unknown allowlisted action");
  const depends=row.dependsOn??[];
  if(!Array.isArray(depends)||depends.length>MAX_NODES||
    depends.some(d=>!NAME.test(d||""))||new Set(depends).size!==depends.length)
    throw Error("Invalid dependency list");
  const weight=row.cost??1;
  if(!validInt(weight,1,ACTIONS[row.type].maxCost))throw Error("Task budget invalid");
  const retry=row.retries??0;
  if(!validInt(retry,0,ACTIONS[row.type].retryable?3:0))
    throw Error("Task retry policy invalid");
  const inputs=canonical(row.input??{});
  if(JSON.stringify(inputs).length>8192)throw Error("Task input too large");
  return Object.freeze({id:row.id,type:row.type,dependsOn:[...depends].sort(),
    cost:weight,retries:retry,input:inputs});
}
export function compilePlan(spec,{maxCost=1024,maxParallel=16}={}){
  if(!validInt(maxCost,1,8192)||!validInt(maxParallel,1,32))
    throw Error("Invalid compilation limits");
  if(!spec||typeof spec!=="object"||Array.isArray(spec)||
     !NAME.test(spec.id||"")||!Array.isArray(spec.nodes)||
     spec.nodes.length<1||spec.nodes.length>MAX_NODES)throw Error("Invalid plan schema");
  const normalized=spec.nodes.map(validateNode);
  const byId=new Map();
  for(const node of normalized){
    if(byId.has(node.id))throw Error("Duplicate task identifier");
    byId.set(node.id,node);
  }
  let edges=0,totalCost=0;
  const downstream=new Map(normalized.map(n=>[n.id,[]]));
  const unresolved=new Map();
  for(const node of normalized){
    totalCost+=node.cost;
    if(totalCost>maxCost)throw Error("Plan exceeds approved budget");
    for(const dep of node.dependsOn){
      if(!byId.has(dep))throw Error("Unknown task dependency");
      if(dep===node.id)throw Error("Self dependency");
      downstream.get(dep).push(node.id);
      edges++;
      if(edges>MAX_EDGES)throw Error("Dependency capacity exhausted");
    }
    unresolved.set(node.id,node.dependsOn.length);
  }
  let ready=normalized.filter(n=>unresolved.get(n.id)===0).map(n=>n.id).sort();
  const waves=[],ordered=[];
  while(ready.length){
    const wave=ready.splice(0,maxParallel);
    waves.push(wave);
    for(const id of wave) {
      ordered.push(id);
      for(const target of downstream.get(id)){
        const left=unresolved.get(target)-1;
        unresolved.set(target,left);
        if(left===0)ready.push(target);
      }
    }
    ready.sort();
  }
  if(ordered.length!==normalized.length)throw Error("Dependency cycle detected");
  const body={schema:1,id:spec.id,nodes:normalized.sort((a,b)=>a.id.localeCompare(b.id)),
    order:ordered,waves,totalCost,edges,maxParallel};
  if(JSON.stringify(body).length>MAX_BYTES)throw Error("Compiled plan capacity exceeded");
  return Object.freeze({...body,digest:sha(body)});
}
export function verifyCompiledPlan(plan){
  if(!plan||typeof plan!=="object"||typeof plan.digest!=="string")
    throw Error("Missing compiled plan");
  const fresh=compilePlan({id:plan.id,nodes:plan.nodes},
    {maxCost:8192,maxParallel:plan.maxParallel});
  if(sha({schema:plan.schema,id:plan.id,nodes:plan.nodes,order:plan.order,
    waves:plan.waves,totalCost:plan.totalCost,edges:plan.edges,
    maxParallel:plan.maxParallel})!==plan.digest||fresh.digest!==plan.digest)
    throw Error("Compiled plan integrity mismatch");
  return true;
}
export function replayPlan(plan,events){
  verifyCompiledPlan(plan);
  if(!Array.isArray(events)||events.length>8192)throw Error("Invalid replay event history");
  const states=new Map(plan.nodes.map(n=>[n.id,{status:"pending",attempts:0,resultHash:null}]));
  const byId=new Map(plan.nodes.map(n=>[n.id,n]));
  let lastSeq=0;
  for(const event of events){
    if(!event||!validInt(event.seq,lastSeq+1,lastSeq+1)||
       !byId.has(event.id)||!["start","complete","fail","skip"].includes(event.kind))
      throw Error("Invalid ordered task event");
    lastSeq=event.seq;
    const state=states.get(event.id), node=byId.get(event.id);
    if(event.kind==="start"){
      if(!["pending","retry"].includes(state.status))throw Error("Invalid task start transition");
      if(state.attempts>node.retries)throw Error("Task attempt budget exceeded");
      for(const dep of node.dependsOn)if(states.get(dep).status!=="done")
        throw Error("Unresolved task dependency");
      state.attempts++;state.status="running";
    }else if(event.kind==="complete"){
      if(state.status!=="running"||typeof event.resultHash!=="string"||
         !/^[a-f0-9]{64}$/.test(event.resultHash))throw Error("Invalid completion receipt");
      state.status="done";state.resultHash=event.resultHash;
    }else if(event.kind==="fail"){
      if(state.status!=="running")throw Error("Invalid failure transition");
      state.status=state.attempts<=node.retries?"retry":"failed";
    }else{
      if(state.status!=="pending"||!node.dependsOn.some(d=>
        ["failed","skipped"].includes(states.get(d).status)))
        throw Error("Invalid downstream skip");
      state.status="skipped";
    }
  }
  return {schema:1,plan:plan.digest,seq:lastSeq,
    states:Object.fromEntries([...states.entries()].sort((a,b)=>a[0].localeCompare(b[0]))),
    done:[...states.values()].filter(s=>s.status==="done").length,
    failed:[...states.values()].filter(s=>s.status==="failed").length};
}
export function nextRunnable(plan,replay,limit=16){
  verifyCompiledPlan(plan);
  if(!validInt(limit,1,32)||replay?.plan!==plan.digest)
    throw Error("Mismatched plan replay");
  return plan.order.filter(id=>{
    const state=replay.states[id];
    if(!state||!["pending","retry"].includes(state.status))return false;
    const node=plan.nodes.find(n=>n.id===id);
    return node.dependsOn.every(dep=>replay.states[dep]?.status==="done");
  }).slice(0,limit);
}
