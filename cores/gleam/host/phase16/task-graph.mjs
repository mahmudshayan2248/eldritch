// Deterministic, bounded task DAG construction and event-free planning.
import {
  LIMITS, assert, boundedArray, digest, finite, identifier,
  integer, object, safeClone, text,
} from "./primitives.mjs";
export const TASK_STATES = Object.freeze([
  "pending", "ready", "leased", "blocked", "done", "dead", "cancelled",
]);
const STATE_SET = new Set(TASK_STATES);
const PRIORITY_MIN = -1000;
const PRIORITY_MAX = 1000;

export function normalizeTask(raw) {
  object(raw, "task");
  const id = identifier(raw.id, "task id");
  const deps = boundedArray(raw.deps ?? [], 64, "dependencies")
    .map(item => identifier(item, "dependency id"));
  assert(new Set(deps).size === deps.length, "E_DAG_DUP",
    "Duplicate task dependency");
  assert(!deps.includes(id), "E_DAG_SELF", "Task cannot depend on itself");
  const priority = integer(raw.priority ?? 0, PRIORITY_MIN,
    PRIORITY_MAX, "task priority");
  const estimate = integer(raw.estimate ?? 1, 1, 1_000_000,
    "task cost estimate");
  const deadline = raw.deadline === null || raw.deadline === undefined ?
    null : integer(raw.deadline, 0, Number.MAX_SAFE_INTEGER, "deadline");
  const state = raw.state ?? "pending";
  assert(STATE_SET.has(state), "E_TASK_STATE", "Invalid task state");
  const labels = boundedArray(raw.labels ?? [], 32, "labels")
    .map(label => identifier(label, "label"));
  assert(new Set(labels).size === labels.length,
    "E_TASK_LABEL", "Duplicate label");
  return {
    id, deps, priority, estimate, deadline, state, labels,
    payload: safeClone(raw.payload ?? null),
  };
}
export function normalizeGraph(raw) {
  const source = Array.isArray(raw) ? raw : object(raw, "task graph").tasks;
  const tasks = boundedArray(source, LIMITS.maxSteps, "task graph")
    .map(normalizeTask);
  const ids = new Set();
  for (const task of tasks) {
    assert(!ids.has(task.id), "E_DAG_ID", "Duplicate task id");
    ids.add(task.id);
  }
  for (const task of tasks) {
    for (const parent of task.deps) {
      assert(ids.has(parent), "E_DAG_MISSING",
        "Task " + task.id + " references missing dependency " + parent);
    }
  }
  const graph = { tasks: tasks.sort((a, b) =>
    a.id.localeCompare(b.id)) };
  topologicalOrder(graph);
  return graph;
}
export function taskMap(graph) {
  const normalized = normalizeGraph(graph);
  return new Map(normalized.tasks.map(task => [task.id, task]));
}
export function topologicalOrder(raw) {
  // The algorithm does not call normalizeGraph: validation uses this function.
  const tasks = Array.isArray(raw) ? raw : raw.tasks;
  boundedArray(tasks, LIMITS.maxSteps);
  const byId = new Map(tasks.map(task => [task.id, task]));
  const indegree = new Map(tasks.map(task => [task.id, task.deps.length]));
  const dependents = new Map(tasks.map(task => [task.id, []]));
  for (const task of tasks) {
    for (const parent of task.deps) {
      assert(byId.has(parent), "E_DAG_MISSING", "Missing dependency");
      dependents.get(parent).push(task.id);
    }
  }
  const queue = tasks.filter(task => indegree.get(task.id) === 0)
    .map(task => task.id).sort();
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const child of dependents.get(id).sort()) {
      indegree.set(child, indegree.get(child) - 1);
      if (indegree.get(child) === 0) {
        queue.push(child);
        queue.sort();
      }
    }
  }
  assert(order.length === tasks.length, "E_DAG_CYCLE",
    "Cyclic task dependencies");
  return order;
}
export function graphLevels(raw) {
  const graph = normalizeGraph(raw);
  const order = topologicalOrder(graph);
  const byId = new Map(graph.tasks.map(task => [task.id, task]));
  const depths = new Map();
  for (const id of order) {
    const task = byId.get(id);
    const depth = task.deps.length ?
      1 + Math.max(...task.deps.map(d => depths.get(d))) : 0;
    depths.set(id, depth);
  }
  const levels = [];
  for (const id of order) {
    const depth = depths.get(id);
    while (levels.length <= depth) levels.push([]);
    levels[depth].push(id);
  }
  return levels.map(level => level.sort());
}
export function graphSummary(raw) {
  const graph = normalizeGraph(raw);
  const dependents = new Map(graph.tasks.map(task => [task.id, 0]));
  for (const task of graph.tasks) {
    for (const parent of task.deps) {
      dependents.set(parent, dependents.get(parent) + 1);
    }
  }
  const roots = graph.tasks.filter(task => task.deps.length === 0)
    .map(task => task.id);
  const leaves = graph.tasks.filter(task => !dependents.get(task.id))
    .map(task => task.id);
  const levels = graphLevels(graph);
  return {
    count: graph.tasks.length,
    roots,
    leaves,
    levels: levels.length,
    maximumWidth: Math.max(0, ...levels.map(level => level.length)),
    totalEstimate: graph.tasks.reduce((sum, task) =>
      sum + task.estimate, 0),
    states: Object.fromEntries(TASK_STATES.map(state =>
      [state, graph.tasks.filter(task => task.state === state).length])),
    fingerprint: digest(graph),
  };
}
export function dependenciesSatisfied(task, states) {
  for (const dependency of task.deps) {
    if (states.get(dependency) !== "done") return false;
  }
  return true;
}
export function taskEligibility(graph, now = Date.now()) {
  integer(now, 0, Number.MAX_SAFE_INTEGER, "now");
  const normalized = normalizeGraph(graph);
  const states = new Map(normalized.tasks.map(task => [task.id, task.state]));
  return normalized.tasks.map(task => {
    const blockers = task.deps.filter(id => states.get(id) !== "done");
    const expired = task.deadline !== null && task.deadline < now;
    const eligible = task.state === "pending" &&
      blockers.length === 0 && !expired;
    return {
      id: task.id,
      eligible,
      blockers,
      expired,
      state: task.state,
      priority: task.priority,
      estimate: task.estimate,
      deadline: task.deadline,
    };
  });
}
function rank(a, b) {
  return b.priority - a.priority ||
    (a.deadline ?? Number.MAX_SAFE_INTEGER) -
      (b.deadline ?? Number.MAX_SAFE_INTEGER) ||
    a.estimate - b.estimate ||
    a.id.localeCompare(b.id);
}
export function planReady(graph, options = {}) {
  object(options, "plan options");
  const now = integer(options.now ?? Date.now(), 0,
    Number.MAX_SAFE_INTEGER, "now");
  const limit = integer(options.limit ?? 16, 1, LIMITS.maxSteps, "limit");
  const budget = integer(options.budget ?? 1_000_000, 0,
    1_000_000_000, "budget");
  const eligibility = taskEligibility(graph, now);
  let remaining = budget;
  const selected = [];
  const deferred = [];
  for (const task of eligibility.filter(x => x.eligible).sort(rank)) {
    if (selected.length < limit && task.estimate <= remaining) {
      selected.push(task.id);
      remaining -= task.estimate;
    } else {
      deferred.push(task.id);
    }
  }
  return { at: now, selected, deferred, budget, spent: budget - remaining,
    remaining, rejected: eligibility.filter(x => !x.eligible), readOnly: true };
}
export function applyTaskTransition(raw, id, target, options = {}) {
  const graph = normalizeGraph(raw);
  const taskId = identifier(id);
  const task = graph.tasks.find(entry => entry.id === taskId);
  assert(task !== undefined, "E_TASK_MISSING", "Task not found");
  assert(STATE_SET.has(target), "E_TASK_STATE", "Invalid target state");
  const permitted = {
    pending: ["ready", "blocked", "cancelled"],
    ready: ["leased", "cancelled", "blocked"],
    leased: ["done", "dead", "pending"],
    blocked: ["pending", "cancelled"],
    done: [], dead: [], cancelled: [],
  };
  if (task.state === target) {
    return { graph, changed: false, state: task.state,
      fingerprint: digest(graph) };
  }
  assert(permitted[task.state].includes(target), "E_TASK_TRANSITION",
    "Task transition not permitted");
  if (target === "ready") {
    const states = new Map(graph.tasks.map(t => [t.id, t.state]));
    assert(dependenciesSatisfied(task, states), "E_TASK_BLOCKED",
      "Unfinished dependencies");
  }
  if (target === "done") {
    assert(options.receipt === "COMPLETE_DETERMINISTIC_TASK",
      "E_TASK_APPROVAL", "Explicit completion receipt required");
  }
  task.state = target;
  return { graph, changed: true, state: target, fingerprint: digest(graph) };
}
export function cancelCascade(raw, id) {
  const graph = normalizeGraph(raw);
  const root = identifier(id);
  assert(graph.tasks.some(task => task.id === root), "E_TASK_MISSING",
    "Task not found");
  const cancelled = new Set([root]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of graph.tasks) {
      if (!cancelled.has(task.id) &&
          task.deps.some(dep => cancelled.has(dep))) {
        cancelled.add(task.id);
        changed = true;
      }
    }
  }
  for (const task of graph.tasks) {
    if (!cancelled.has(task.id)) continue;
    assert(!["leased", "done"].includes(task.state), "E_TASK_ACTIVE",
      "Active or completed tasks prevent cascading cancellation");
  }
  for (const task of graph.tasks) {
    if (cancelled.has(task.id)) task.state = "cancelled";
  }
  return { graph, cancelled: [...cancelled].sort() };
}
export function criticalPath(raw) {
  const graph = normalizeGraph(raw);
  const byId = new Map(graph.tasks.map(t => [t.id, t]));
  const order = topologicalOrder(graph);
  const costs = new Map();
  const predecessor = new Map();
  for (const id of order) {
    const task = byId.get(id);
    const paths = task.deps.map(parent => [parent, costs.get(parent)]);
    paths.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const leader = paths[0] ?? null;
    costs.set(id, task.estimate + (leader ? leader[1] : 0));
    predecessor.set(id, leader ? leader[0] : null);
  }
  const ranked = [...costs].sort((a, b) =>
    b[1] - a[1] || a[0].localeCompare(b[0]));
  const end = ranked[0]?.[0];
  const path = [];
  for (let at = end; at != null; at = predecessor.get(at)) {
    path.unshift(at);
  }
  return { path, estimatedCost: end ? costs.get(end) : 0,
    byTask: Object.fromEntries([...costs].sort(([a], [b]) =>
      a.localeCompare(b))) };
}
export function graphImpact(raw, id) {
  const graph = normalizeGraph(raw);
  const key = identifier(id);
  assert(graph.tasks.some(t => t.id === key), "E_TASK_MISSING", "Unknown task");
  const descendants = new Set();
  let frontier = [key];
  while (frontier.length) {
    const current = frontier.shift();
    for (const task of graph.tasks) {
      if (task.deps.includes(current) && !descendants.has(task.id)) {
        descendants.add(task.id);
        frontier.push(task.id);
      }
    }
  }
  return { task: key, affected: [...descendants].sort(),
    affectedEstimate: graph.tasks.filter(t => descendants.has(t.id))
      .reduce((sum, t) => sum + t.estimate, 0) };
}
