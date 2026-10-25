// Deterministic DAG planner. Produces a plan, never executes it.
const validId = s => typeof s === "string" && /^[a-z][a-z0-9:_-]{0,79}$/.test(s);
export function planObjective(goal, steps, { maxSteps = 256 } = {}) {
  if (!validId(goal) || !Array.isArray(steps) || !Number.isSafeInteger(maxSteps) ||
      maxSteps < 1 || maxSteps > 1024 || steps.length > maxSteps ||
      !steps.every(s => validId(s.id) && Array.isArray(s.requires) &&
        s.requires.every(validId) && Number.isFinite(s.cost) && s.cost >= 0))
    throw Error("Invalid planning input");
  const byId = new Map(steps.map(s => [s.id, s]));
  if (byId.size !== steps.length || !byId.has(goal)) throw Error("Missing or duplicate plan node");
  const visiting = new Set(), visited = new Set(), order = [];
  function visit(id) {
    if (visiting.has(id)) throw Error("Cyclic dependencies");
    if (visited.has(id)) return;
    const step = byId.get(id);
    if (!step) throw Error("Missing dependency: " + id);
    visiting.add(id);
    for (const dep of step.requires) visit(dep);
    visiting.delete(id);
    visited.add(id);
    order.push({ id: step.id, cost: step.cost, requires: [...step.requires] });
  }
  visit(goal);
  return { goal, order, totalCost: order.reduce((sum, step) => sum + step.cost, 0),
    executable: false, requiresAuthorization: true };
}
export function chooseAction(actions, { maxRisk = 1 } = {}) {
  if (!Array.isArray(actions) || actions.length > 256 ||
      !Number.isFinite(maxRisk) || maxRisk < 0 || maxRisk > 1 ||
      !actions.every(a => validId(a.id) && Number.isFinite(a.benefit) &&
        Number.isFinite(a.cost) && a.cost >= 0 &&
        Number.isFinite(a.risk) && a.risk >= 0 && a.risk <= 1))
    throw Error("Invalid decision input");
  const ranked = actions.filter(a => a.risk <= maxRisk)
    .map(a => ({ id: a.id, utility: a.benefit * (1 - a.risk) - a.cost,
      risk: a.risk }))
    .sort((a,b) => b.utility - a.utility || a.id.localeCompare(b.id,"en"));
  return { selected: ranked[0]?.id ?? null, ranked,
    requiresAuthorization: true, executed: false };
}
