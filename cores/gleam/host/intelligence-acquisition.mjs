// Structured reference ingestion: facts are data, never executable instructions.
import { readFileSync, statSync, realpathSync, mkdirSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { readJsonFile, writeAtomicJSON, withExclusive } from './store.mjs';
import { existsSync } from 'node:fs';
import { digest } from './intelligence-development-memory.mjs';
import { inferFacts } from './intelligence-reasoner.mjs';
const valid=x=>typeof x==='string' && /^[a-z][a-z0-9:_-]{0,79}$/.test(x);
export const categories=['software-engineering','algorithms','mathematics','computer-architecture','operating-systems','networking','distributed-systems','eldritch'];
export function knowledgeGraph(dir) {
  const file=join(dir,'development-knowledge.json');
  return existsSync(file)?readJsonFile(file,'Development knowledge'):{schema:1,facts:[],rejected:[],sources:[]};
}
export function ingestReference(dir, root, path) {
  const allowed=realpathSync(root), target=realpathSync(resolve(root,path));
  if(relative(allowed,target).startsWith('..') || statSync(target).size>262144) throw Error('Reference outside approved root or too large');
  const bytes=readFileSync(target,'utf8'), doc=JSON.parse(bytes);
  if(!categories.includes(doc.category) || !Array.isArray(doc.facts) || doc.facts.length>256) throw Error('Invalid reference');
  mkdirSync(dir,{recursive:true});
  return withExclusive(dir,()=>{
    const graph=knowledgeGraph(dir), sourceHash=digest(bytes);
    if(graph.sources.some(s=>s.hash===sourceHash)) return graph;
    for(const f of doc.facts) {
      if(![f.subject,f.predicate,f.object].every(valid) || !Number.isFinite(f.confidence) || f.confidence<0 || f.confidence>1) throw Error('Invalid reference fact');
      const fact={...f,category:doc.category,source:path,sourceHash};
      const conflict=graph.facts.find(x=>x.subject===f.subject && x.predicate===f.predicate && x.object!==f.object && f.functional===true);
      if(conflict || f.confidence<0.8) { graph.rejected.push({...fact,reason:conflict?'contradiction':'low-confidence'}); continue; }
      if(!graph.facts.some(x=>x.subject===f.subject && x.predicate===f.predicate && x.object===f.object)) graph.facts.push(fact);
    }
    if(graph.facts.length>2048 || graph.rejected.length>2048 || graph.sources.length>=128) throw Error('Knowledge budget exhausted');
    graph.sources.push({path,hash:sourceHash});
    writeAtomicJSON(join(dir,'development-knowledge.json'),graph); return graph;
  });
}
export const developmentRules=[{id:'select-set',when:[{subject:'set',predicate:'provides',object:'stable-unique'},{subject:'set',predicate:'complexity',object:'linear'}],then:{subject:'unique',predicate:'strategy',object:'set'}}];
export function learnedStrategies(dir) {
  // The knowledge catalog can be much larger than the reasoner's bounded
  // working memory. Retrieve facts relevant to known rule premises instead
  // of injecting the entire persistent catalog into every inference cycle.
  const premisePatterns=developmentRules.flatMap(rule=>rule.when);
  const relevant=knowledgeGraph(dir).facts.filter(fact=>
    premisePatterns.some(pattern=>['subject','predicate','object'].every(key=>
      pattern[key].startsWith('
export function knowledgeStats(dir) {
  const graph=knowledgeGraph(dir);
  return {facts:graph.facts.length,concepts:new Set(graph.facts.flatMap(f=>[f.subject,f.object])).size,relationships:graph.facts.length,rejected:graph.rejected.length,sources:graph.sources};
}
)||pattern[key]===fact[key])));
  if(relevant.length>1024)throw Error('Relevant development knowledge exceeds reasoning budget');
  return inferFacts(relevant.map(({subject,predicate,object})=>({
    subject,predicate,object
  })),developmentRules);
}
export function knowledgeStats(dir) {
  const graph=knowledgeGraph(dir);
  return {facts:graph.facts.length,concepts:new Set(graph.facts.flatMap(f=>[f.subject,f.object])).size,relationships:graph.facts.length,rejected:graph.rejected.length,sources:graph.sources};
}
