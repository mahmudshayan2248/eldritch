// ELDRITCH-generated goal-directed proof engine.
const name = value => typeof value === 'string' && (/^[a-z][a-z0-9:_-]{0,79}$/).test(value);
const term = value => name(value) || typeof value === 'string' && (/^\$[a-z][a-z0-9_]{0,39}$/).test(value);
const atom = value => value && typeof value === 'object' && ['subject', 'predicate', 'object'].every(key => term(value[key]));
const ground = value => value && ['subject', 'predicate', 'object'].every(key => name(value[key]));
const key = value => JSON.stringify([value.subject, value.predicate, value.object]);
const vars = pattern => Object.values(pattern).filter(value => typeof value === 'string' && value.startsWith('$'));
const unify = (pattern, goal) => {
  const bindings = {};
  for (const field of ['subject', 'predicate', 'object']) {
    const value = pattern[field], actual = goal[field];
    if (value.startsWith('$')) {
      if (bindings[value] !== undefined && bindings[value] !== actual) return null;
      bindings[value] = actual;
    } else if (value !== actual) return null;
  }
  return bindings;
};
const instantiate = (pattern, bindings) => {
  const answer = {};
  for (const field of ['subject', 'predicate', 'object']) {
    const value = pattern[field];
    const assigned = value.startsWith('$') ? bindings[value] : value;
    if (!name(assigned)) return null;
    answer[field] = assigned;
  }
  return answer;
};
export function proveGoal(facts, rules, goal, options = {}) {
  if (!Array.isArray(facts) || facts.length > 16384 || !Array.isArray(rules) || rules.length > 64 || !ground(goal) || !options || typeof options !== 'object') throw Error('Invalid proof input');
  const maxDepth = options.maxDepth ?? 8, maxSteps = options.maxSteps ?? 4096;
  const minConfidence = options.minConfidence ?? 0;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > 12 || !Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 8192 || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) throw Error('Invalid proof budget');
  for (const fact of facts) {
    if (!ground(fact) || fact.confidence !== undefined && (!Number.isFinite(fact.confidence) || fact.confidence < 0 || fact.confidence > 1)) throw Error('Invalid sourced fact');
  }
  const seenIds = new Set();
  for (const rule of rules) {
    if (!rule || !name(rule.id) || seenIds.has(rule.id) || !atom(rule.then) || !Array.isArray(rule.when) || rule.when.length < 1 || rule.when.length > 8 || !rule.when.every(atom)) throw Error('Invalid proof rule');
    seenIds.add(rule.id);
    const headVars = new Set(vars(rule.then));
    if (rule.when.some(part => vars(part).some(variable => !headVars.has(variable)))) throw Error('Unbound premise variable');
  }
  const byGoal = new Map();
  for (let i = 0; i < facts.length; i++) {
    const fact = facts[i];
    if ((fact.confidence ?? 1) < minConfidence) continue;
    const k = key(fact);
    if (!byGoal.has(k)) byGoal.set(k, []);
    byGoal.get(k).push(i);
  }
  const rankedFacts = indices => indices.slice().sort((a, b) => (facts[b].confidence ?? 1) - (facts[a].confidence ?? 1) || a - b);
  let steps = 0, limitReached = false;
  const active = new Set();
  const solve = (target, depth) => {
    if (steps >= maxSteps) {
      limitReached = true;
      return null;
    }
    steps++;
    const k = key(target);
    if (active.has(k)) return null;
    const direct = rankedFacts(byGoal.get(k) ?? []);
    if (direct.length) {
      const index = direct[0], fact = facts[index];
      return {
        type: 'fact',
        goal: target,
        index,
        fact,
        confidence: fact.confidence ?? 1
      };
    }
    if (depth >= maxDepth) {
      if (rules.some(rule => unify(rule.then, target) !== null)) limitReached = true;
      return null;
    }
    active.add(k);
    try {
      for (const rule of rules) {
        const bindings = unify(rule.then, target);
        if (bindings === null) continue;
        const premises = [];
        let valid = true;
        for (const pattern of rule.when) {
          const subgoal = instantiate(pattern, bindings);
          if (!subgoal) {
            valid = false;
            break;
          }
          const supporting = solve(subgoal, depth + 1);
          if (!supporting) {
            valid = false;
            break;
          }
          premises.push(supporting);
        }
        if (valid) {
          return {
            type: 'rule',
            goal: target,
            ruleId: rule.id,
            bindings,
            premises,
            confidence: Math.min(...premises.map(p => p.confidence))
          };
        }
        if (steps >= maxSteps) break;
      }
    } finally {
      active.delete(k);
    }
    return null;
  };
  const proof = solve(goal, 0);
  return {
    schema: 1,
    engine: 'eldritch-generated-backward-chainer',
    strategy: "indexed",
    goal,
    proved: !!proof,
    status: proof ? 'proved' : limitReached ? 'budget-exhausted' : 'unproved',
    proof,
    steps,
    limits: {
      maxDepth,
      maxSteps,
      minConfidence
    },
    factsConsidered: byGoal.size,
    rulesConsidered: rules.length
  };
}
