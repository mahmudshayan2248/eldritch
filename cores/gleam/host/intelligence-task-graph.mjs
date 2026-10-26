// Phase 34: bounded deterministic DAG validation and dependency scheduling.
// Dependency edges are zero-based task indexes; they may point only backward.
// This enforces acyclicity and deterministic topological order without DFS.
export function validateTaskGraph(tasks){
  if(!Array.isArray(tasks)||tasks.length<1||tasks.length>32)
    throw Error('Invalid bounded dependency graph');
  let edges=0;
  const graph=tasks.map((task,index)=>{
    const deps=task.dependsOn??[];
    if(!Array.isArray(deps)||deps.length>32||
       deps.some(dep=>!Number.isSafeInteger(dep)||dep<0||dep>=index)||
       new Set(deps).size!==deps.length)
      throw Error('Invalid dependency edge: must point to an earlier task');
    edges+=deps.length;
    return [...deps].sort((a,b)=>a-b);
  });
  if(edges>256)throw Error('Dependency edge budget exceeded');
  return {schema:1,nodes:tasks.length,edges,dependencies:graph,
    topologicalOrder:tasks.map((_,index)=>index)};
}
export function scheduleTaskGraph(graph,states,{maxItems=32}={}){
  if(!graph||graph.schema!==1||!Array.isArray(states)||
     states.length!==graph.nodes||!Number.isSafeInteger(maxItems)||
     maxItems<1||maxItems>32)
    throw Error('Invalid graph scheduling request');
  const ready=[],blocked=[],waiting=[];
  for(let index=0;index<states.length;index++){
    if(states[index].status!=='pending')continue;
    const deps=graph.dependencies[index];
    if(deps.some(dep=>['failed','quarantined','blocked'].includes(states[dep].status))){
      blocked.push(index);
    }else if(deps.every(dep=>states[dep].status==='verified')){
      ready.push(index);
    }else{
      waiting.push(index);
    }
  }
  return {schema:1,ready:ready.slice(0,maxItems),
    blocked,waiting,remainingReady:Math.max(0,ready.length-maxItems),
    policy:'deterministic-topological-proof-gated'};
}
