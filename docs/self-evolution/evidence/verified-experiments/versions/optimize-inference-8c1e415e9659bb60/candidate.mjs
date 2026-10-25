const name = x => typeof x === "string" && (/^[a-z][a-z0-9:_-]{0,79}$/).test(x);
const term = x => name(x) || typeof x === "string" && (/^\$[a-z][a-z0-9_]{0,39}$/).test(x);
const atom = x => x && term(x.subject) && term(x.predicate) && term(x.object);
const key = x => JSON.stringify([x.subject, x.predicate, x.object]);
export function inferFacts(facts, rules, {maxRounds = 12, maxFacts = 2048} = {}) {
  if (!Array.isArray(facts) || !Array.isArray(rules) || facts.length > maxFacts || rules.length > 128 || !Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > 64 || !Number.isSafeInteger(maxFacts) || maxFacts < 1 || maxFacts > 8192 || !facts.every(f => atom(f) && Object.values(f).every(name)) || !rules.every(r => name(r.id) && Array.isArray(r.when) && r.when.length > 0 && r.when.length <= 8 && r.when.every(atom) && atom(r.then))) throw Error("Invalid reasoning input");
  const known = new Map(facts.map(f => [key(f), {
    ...f,
    derived: false
  }]));
  const predicateIndex = new Map();
  function indexFact(fact) {
    if (!predicateIndex.has(fact.predicate)) predicateIndex.set(fact.predicate, []);
    predicateIndex.get(fact.predicate).push(fact);
  }
  for (const fact of known.values()) indexFact(fact);
  const proofs = [];
  let rounds = 0;
  for (; rounds < maxRounds; rounds++) {
    let changed = false;
    for (const rule of rules) {
      const bind = (pattern, fact, bindings) => {
        const next = {
          ...bindings
        };
        for (const field of ["subject", "predicate", "object"]) {
          const v = pattern[field];
          if (v.startsWith("$")) {
            if (next[v] !== undefined && next[v] !== fact[field]) return null;
            next[v] = fact[field];
          } else if (v !== fact[field]) return null;
        }
        return next;
      };
      let matches = [{
        bindings: {},
        premises: []
      }];
      for (const pattern of rule.when) {
        const next = [];
        for (const match of matches) for (const fact of pattern.predicate.startsWith("$") ? known.values() : predicateIndex.get(pattern.predicate) || []) {
          const bindings = bind(pattern, fact, match.bindings);
          if (bindings) next.push({
            bindings,
            premises: [...match.premises, key(fact)]
          });
          if (next.length > maxFacts) break;
        }
        matches = next.slice(0, maxFacts);
      }
      for (const match of matches) {
        const derived = {};
        for (const field of ["subject", "predicate", "object"]) {
          const term = rule.then[field];
          derived[field] = term.startsWith("$") ? match.bindings[term] : term;
        }
        if (!atom(derived)) continue;
        const k = key(derived);
        if (!known.has(k)) {
          if (known.size >= maxFacts) return {
            facts: [...known.values()],
            proofs,
            rounds,
            truncated: true
          };
          known.set(k, {
            ...derived,
            derived: true
          });
          indexFact({
            ...derived,
            derived: true
          });
          proofs.push({
            ruleId: rule.id,
            conclusion: k,
            premises: match.premises
          });
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return {
    facts: [...known.values()],
    proofs,
    rounds,
    truncated: rounds === maxRounds
  };
}
