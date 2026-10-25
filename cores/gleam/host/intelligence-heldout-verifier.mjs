// Pure, deterministic held-out verification of decision ordering.
// No dynamic source execution. Explicitly checks unicode and tie semantics.
const compare = (a,b) => b.utility-a.utility ||
  a.id.localeCompare(b.id,"en");
const lexical = (a,b) => b.utility-a.utility ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sign = x => Math.sign(x);
export function verifyTieBreakCandidate({samples=2000, seed=0x52455354}={}) {
  if (!Number.isSafeInteger(samples) || samples<1 || samples>20000 ||
      !Number.isSafeInteger(seed) || seed<0 || seed>0xffffffff)
    throw Error("Invalid verification budget");
  let state=seed>>>0;
  const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
  const ids=["alpha","beta","a2","a10","a-1","a_1","z","ä","é","É","Z","x:1","x:2"];
  const failures=[];
  for(let i=0;i<samples;i++){
    const a={id:ids[next()%ids.length],utility:next()%7};
    const b={id:ids[next()%ids.length],utility:a.utility};
    const expected=sign(compare(a,b)),actual=sign(lexical(a,b));
    if(expected!==actual && failures.length<20)
      failures.push({a:a.id,b:b.id,expected,actual});
  }
  // Exhaustive pairs guarantee deterministic coverage even for small samples.
  for(const left of ids)for(const right of ids){
    const a={id:left,utility:1},b={id:right,utility:1};
    const expected=sign(compare(a,b)),actual=sign(lexical(a,b));
    if(expected!==actual && failures.length<20)
      failures.push({a:left,b:right,expected,actual});
  }
  return {schema:1,seed,samples,exhaustivePairs:ids.length**2,
    equivalent:failures.length===0,failures,requiresHumanApproval:true};
}
