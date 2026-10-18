// Finite bounded combinatorial planners; no general-purpose arbitrary solver.
import { assert, boundedArray, digest, identifier,
  integer, object, safeClone } from "./primitives.mjs";

export function normalizeVariable(raw) {
  object(raw, "constraint variable");
  const id = identifier(raw.id);
  const domain = boundedArray(raw.domain, 32, "variable domain");
  assert(domain.length > 0, "E_CONSTRAINT_DOMAIN", "Empty domain");
  const values = domain.map(value => {
    assert(typeof value === "string" || typeof value === "boolean" ||
      Number.isSafeInteger(value), "E_CONSTRAINT_VALUE",
      "Only scalar finite domain values allowed");
    return value;
  });
  assert(new Set(values.map(value => JSON.stringify(value))).size ===
    values.length, "E_CONSTRAINT_DUP", "Duplicate domain value");
  return { id, domain: values };
}
export function normalizeConstraint(raw, ids) {
  object(raw);
  const kind = raw.kind;
  assert(["eq", "ne", "lt", "lte", "gt", "gte", "all-different",
    "sum-lte", "sum-gte", "sum-eq", "implies", "at-least-one",
    "at-most-one"].includes(kind), "E_CONSTRAINT_KIND",
    "Unsupported bounded constraint");
  const fields = boundedArray(raw.fields ?? [], 32).map(identifier);
  assert(fields.length > 0 && fields.every(id => ids.has(id)),
    "E_CONSTRAINT_REF", "Constraint references missing variable");
  const value = raw.value ?? null;
  if (["sum-lte", "sum-gte", "sum-eq"].includes(kind)) {
    assert(Number.isSafeInteger(value), "E_CONSTRAINT_VALUE",
      "Sum bound must be an integer");
  }
  return { kind, fields, value: safeClone(value) };
}
export function normalizeProblem(raw) {
  object(raw, "constraint problem");
  const variables = boundedArray(raw.variables, 16)
    .map(normalizeVariable);
  const ids = new Set();
  for (const variable of variables) {
    assert(!ids.has(variable.id), "E_CONSTRAINT_DUP",
      "Duplicate variable id");
    ids.add(variable.id);
  }
  const constraints = boundedArray(raw.constraints ?? [], 64)
    .map(rule => normalizeConstraint(rule, ids));
  const maxAssignments = variables.reduce((size, variable) =>
    size * variable.domain.length, 1);
  assert(maxAssignments <= 1_000_000, "E_CONSTRAINT_SIZE",
    "Search space exceeds safe bound");
  return { variables, constraints, maxAssignments };
}
export function checkConstraint(rule, assignment, complete = false) {
  const values = rule.fields.map(id => assignment[id]);
  const known = values.filter(value => value !== undefined);
  if (!complete && known.length !== values.length) return null;
  if (rule.kind === "eq") return values.length === 2 ?
    values[0] === values[1] : values[0] === rule.value;
  if (rule.kind === "ne") return values.length === 2 ?
    values[0] !== values[1] : values[0] !== rule.value;
  if (rule.kind === "lt") return values[0] < values[1];
  if (rule.kind === "lte") return values[0] <= values[1];
  if (rule.kind === "gt") return values[0] > values[1];
  if (rule.kind === "gte") return values[0] >= values[1];
  if (rule.kind === "all-different") {
    return new Set(values.map(value => JSON.stringify(value))).size ===
      values.length;
  }
  if (rule.kind === "sum-lte") {
    return values.every(Number.isSafeInteger) &&
      values.reduce((a, b) => a + b, 0) <= rule.value;
  }
  if (rule.kind === "sum-gte") {
    return values.every(Number.isSafeInteger) &&
      values.reduce((a, b) => a + b, 0) >= rule.value;
  }
  if (rule.kind === "sum-eq") {
    return values.every(Number.isSafeInteger) &&
      values.reduce((a, b) => a + b, 0) === rule.value;
  }
  if (rule.kind === "implies") {
    return !Boolean(values[0]) || Boolean(values[1]);
  }
  if (rule.kind === "at-least-one") return values.some(Boolean);
  if (rule.kind === "at-most-one") {
    return values.filter(Boolean).length <= 1;
  }
  return false;
}
export function evaluateAssignment(raw, assignment) {
  const problem = normalizeProblem(raw);
  object(assignment);
  const constraints = problem.constraints.map((rule, index) => ({
    index, kind: rule.kind, met: checkConstraint(rule, assignment, true),
  }));
  const assigned = problem.variables.filter(variable =>
    Object.hasOwn(assignment, variable.id));
  const validDomains = assigned.every(variable =>
    variable.domain.some(value =>
      value === assignment[variable.id]));
  return {
    valid: validDomains && assigned.length === problem.variables.length &&
      constraints.every(entry => entry.met),
    variablesAssigned: assigned.length,
    constraints,
    validDomains,
  };
}
export function solveConstraints(raw, options = {}) {
  const problem = normalizeProblem(raw);
  object(options);
  const limit = integer(options.limit ?? 1, 1, 100);
  const maxVisits = integer(options.maxVisits ?? 1_000_000, 1, 1_000_000);
  const ordered = [...problem.variables].sort((a, b) =>
    a.domain.length - b.domain.length || a.id.localeCompare(b.id));
  const solutions = [];
  const assignment = {};
  let visited = 0;
  let truncated = false;
  const search = (index) => {
    if (solutions.length >= limit) return;
    if (visited >= maxVisits) { truncated = true; return; }
    if (index === ordered.length) {
      const valid = problem.constraints.every(rule =>
        checkConstraint(rule, assignment, true));
      if (valid) solutions.push(safeClone(assignment));
      return;
    }
    const variable = ordered[index];
    for (const value of variable.domain) {
      if (solutions.length >= limit || visited >= maxVisits) {
        if (visited >= maxVisits) truncated = true;
        break;
      }
      assignment[variable.id] = value;
      visited++;
      const invalid = problem.constraints.some(rule =>
        checkConstraint(rule, assignment) === false);
      if (!invalid) search(index + 1);
      delete assignment[variable.id];
    }
  };
  search(0);
  return { solutions, visited, truncated,
    complete: !truncated, searchBound: maxVisits,
    fingerprint: digest(problem), executedExternalWork: false };
}
export function enumerateSolutions(raw, limit = 100) {
  return solveConstraints(raw, { limit, maxVisits: 1_000_000 });
}
export function satisfiable(raw) {
  const result = solveConstraints(raw, { limit: 1 });
  return { satisfiable: result.solutions.length > 0,
    provenUnsatisfiable: result.solutions.length === 0 && !result.truncated,
    proofLimitReached: result.truncated };
}
export function explainUnsatisfied(raw, assignment) {
  const result = evaluateAssignment(raw, assignment);
  return {
    valid: result.valid,
    rejected: result.constraints.filter(rule => !rule.met),
    missingVariables: normalizeProblem(raw).variables.filter(variable =>
      !Object.hasOwn(assignment, variable.id)).map(v => v.id),
  };
}
export function subsetSum(values, target, limit = 1) {
  const numbers = boundedArray(values, 32).map(value =>
    integer(value, 0, 1_000_000));
  const expected = integer(target, 0, 32_000_000);
  const maximum = integer(limit, 1, 100);
  const solutions = [];
  const search = (at, running, indices) => {
    if (solutions.length >= maximum) return;
    if (running === expected) {
      solutions.push({ indices: [...indices],
        values: indices.map(i => numbers[i]) });
      return;
    }
    if (at === numbers.length || running > expected) return;
    search(at + 1, running + numbers[at], [...indices, at]);
    search(at + 1, running, indices);
  };
  search(0, 0, []);
  return solutions;
}
export function capacityAssignment(items, bins) {
  const demands = boundedArray(items, 16).map(item => {
    object(item);
    return { id: identifier(item.id),
      demand: integer(item.demand, 0, 1_000_000) };
  });
  const capacities = boundedArray(bins, 8).map(item => {
    object(item);
    return { id: identifier(item.id),
      capacity: integer(item.capacity, 0, 1_000_000) };
  });
  let visited = 0;
  const assignments = [];
  const remaining = capacities.map(item => item.capacity);
  const backtrack = (index) => {
    if (index === demands.length) return true;
    if (visited >= 250_000) return false;
    for (let bin = 0; bin < capacities.length; bin++) {
      visited++;
      if (remaining[bin] < demands[index].demand) continue;
      remaining[bin] -= demands[index].demand;
      assignments.push({ item: demands[index].id,
        bin: capacities[bin].id });
      if (backtrack(index + 1)) return true;
      assignments.pop();
      remaining[bin] += demands[index].demand;
    }
    return false;
  };
  const feasible = backtrack(0);
  return { feasible, assignments: feasible ? assignments : [],
    visited, bounded: true, externalAssignments: false };
}
export function scheduleAssignment(tasks, machines) {
  const jobs = boundedArray(tasks, 16).map(item => ({
    id: identifier(item.id),
    units: integer(item.units, 1, 1_000_000),
  }));
  const workers = boundedArray(machines, 8).map(item => ({
    id: identifier(item.id),
    capacity: integer(item.capacity, 0, 1_000_000),
  }));
  return capacityAssignment(jobs.map(job =>
    ({ id: job.id, demand: job.units })), workers);
}
