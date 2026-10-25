// Bounded AST synthesis. Strategies return syntax trees, never string substitutions.
import { parse } from 'acorn';
import { generate } from 'astring';
import { synthesizeComposition } from './intelligence-composition.mjs';
import { compileDevelopmentScheduler } from './intelligence-scheduler-synthesis.mjs';
import { synthesizeKnowledgeIndex } from './intelligence-knowledge-synthesis.mjs';
import { synthesizeBackwardChainer } from './intelligence-proof-synthesis.mjs';
export const parseModule = source => parse(source, { ecmaVersion: 2022, sourceType: 'module' });
export function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}
const expression = source => parseModule(`const result = ${source};`).body[0].declarations[0].init;
export function synthesize(spec, source, strategy) {
  if(spec.kind==='backward-chain') {
    if(source!=='')throw Error('Backward chainer must be a fresh generated module');
    return synthesizeBackwardChainer({strategy});
  }
  if(spec.kind==='knowledge-index') {
    if(source!=='')throw Error('Knowledge index must be a new generated experimental module');
    return synthesizeKnowledgeIndex({strategy});
  }
  if (spec.kind === 'scheduler') {
    if(source!=='')throw Error('Scheduler is generated as a new experimental module');
    return compileDevelopmentScheduler({policy:strategy});
  }
  if (spec.kind === 'composed') {
    if (strategy !== 'compose-ast' || source !== '') throw Error('Invalid composition synthesis strategy');
    return synthesizeComposition(spec.contract);
  }
  let tree = parseModule(source);
  if (spec.kind === 'ranking' && strategy === 'fused') {
    const fn=tree.body.find(n=>n.type==='ExportNamedDeclaration' && n.declaration?.id?.name==='chooseAction')?.declaration;
    if(!fn) throw Error('Ranking function missing');
    const index=fn.body.body.findIndex(n=>n.type==='VariableDeclaration' && n.declarations[0]?.id.name==='ranked');
    if(index<0) throw Error('Ranking scope missing');
    const sort=fn.body.body[index].declarations[0].init;
    if(sort.callee.property.name!=='sort') throw Error('Ranking structure changed');
    sort.callee.object=expression('ranked');
    const loop=parseModule('const ranked = []; for (const a of actions) { if (a.risk <= maxRisk) ranked.push({id:a.id,utility:a.benefit*(1-a.risk)-a.cost,risk:a.risk}); }').body;
    fn.body.body.splice(index,1,...loop,{type:'ExpressionStatement',expression:sort});
  } else if (spec.kind === 'ranking') {
    let changed = 0;
    walk(tree, node => {
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'localeCompare') {
        const left = node.callee.object, right = node.arguments[0];
        Object.assign(node, expression('collator.compare(a.id, b.id)'));
        node.arguments = [left, right]; changed++;
      }
    });
    if (changed !== 1) throw Error('Ranking precondition failed');
    tree.body.unshift(parseModule('const collator = new Intl.Collator("en");').body[0]);
  } else if (spec.kind === 'inference') {
    const fn=tree.body.find(n=>n.type==='ExportNamedDeclaration' && n.declaration?.id?.name==='inferFacts')?.declaration;
    if(!fn) throw Error('Inference scope missing');
    walk(fn,n=>{
      if(n.type==='ForOfStatement' && n.left.declarations?.[0]?.id.name==='fact' && n.right.type==='CallExpression' && n.right.callee.object?.name==='known') n.right=expression('pattern.predicate.startsWith("$") ? known.values() : (predicateIndex.get(pattern.predicate) || [])');
      if(n.type==='BlockStatement') for(let i=0;i<n.body.length;i++) {
        const e=n.body[i].expression;
        if(e?.type==='CallExpression' && e.callee.object?.name==='known' && e.callee.property?.name==='set') { n.body.splice(i+1,0,parseModule('indexFact({...derived, derived:true});').body[0]); i++; }
      }
    });
    const index=fn.body.body.findIndex(n=>n.type==='VariableDeclaration' && n.declarations[0]?.id.name==='known');
    fn.body.body.splice(index+1,0,...parseModule('const predicateIndex = new Map(); function indexFact(fact) { if (!predicateIndex.has(fact.predicate)) predicateIndex.set(fact.predicate, []); predicateIndex.get(fact.predicate).push(fact); } for (const fact of known.values()) indexFact(fact);').body);
  } else if (spec.kind === 'refactor') {
    // This strategy is limited to the verified planner scope; reject collisions.
    let occurrences = 0;
    walk(tree, n => { if (n.type === 'Identifier' && n.name === 'activeNodes') throw Error('Rename collision'); });
    walk(tree, n => { if (n.type === 'Identifier' && n.name === 'visiting') { n.name = 'activeNodes'; occurrences++; } });
    if (occurrences !== 4) throw Error('Refactor scope precondition failed');
  } else if (spec.kind === 'unique') {
    const templates = {
      set: 'export function unique(values) { return Array.from(new Set(values)); }',
      scan: 'export function unique(values) { const result = []; for (const value of values) if (!result.includes(value)) result.push(value); return result; }',
      broken: 'export function unique(values) { return values.slice().sort(); }',
    };
    if (!Object.hasOwn(templates, strategy)) throw Error('Unknown synthesis strategy');
    tree = parseModule(templates[strategy]);
  } else if (spec.kind === 'graph') {
    tree = parseModule('export function reachable(edges, start, goal) { const queue = [start]; const seen = new Set(queue); for (let i = 0; i < queue.length; i++) { const current = queue[i]; if (current === goal) return true; for (const [from, to] of edges) if (from === current && !seen.has(to)) { seen.add(to); queue.push(to); } } return false; }');
  } else throw Error('Unsupported specification');
  const generated = generate(tree);
  parseModule(generated);
  return { source: generated, transformation: { kind: spec.kind, strategy, representation: 'ESTree', nodes: (() => { let n=0; walk(tree,()=>n++); return n; })() } };
}
