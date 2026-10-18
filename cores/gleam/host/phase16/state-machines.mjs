// Typed finite-state-machine simulator with guarded deterministic transition traces.
import {
  assert, boundedArray, digest, identifier, integer,
  object, safeClone, text,
} from "./primitives.mjs";
import { evaluatePredicate, validatePredicate } from "./policies.mjs";

export function normalizeMachine(raw) {
  object(raw, "machine");
  const name = identifier(raw.name ?? "machine");
  const states = boundedArray(raw.states, 128)
    .map(value => identifier(value));
  assert(states.length >= 1 && new Set(states).size === states.length,
    "E_MACHINE_STATES", "Machine states missing or repeated");
  const initial = identifier(raw.initial);
  assert(states.includes(initial), "E_MACHINE_INITIAL",
    "Initial state not defined");
  const final = boundedArray(raw.final ?? [], 128).map(identifier);
  assert(final.every(state => states.includes(state)),
    "E_MACHINE_FINAL", "Unknown final state");
  const transitions = boundedArray(raw.transitions, 512).map(item => {
    object(item);
    const id = identifier(item.id);
    const from = identifier(item.from);
    const to = identifier(item.to);
    const event = identifier(item.event);
    assert(states.includes(from) && states.includes(to),
      "E_MACHINE_EDGE", "Transition references unknown state");
    const guard = item.guard === undefined ? null :
      validatePredicate(item.guard);
    const effects = boundedArray(item.effects ?? [], 16)
      .map(value => identifier(value));
    return { id, from, to, event, guard, effects,
      priority: integer(item.priority ?? 0, -100, 100) };
  });
  const ids = new Set();
  for (const transition of transitions) {
    assert(!ids.has(transition.id), "E_MACHINE_DUP",
      "Duplicate transition id");
    ids.add(transition.id);
    assert(!final.includes(transition.from), "E_MACHINE_FINAL",
      "Terminal state cannot have outgoing transitions");
  }
  return {
    name, states: [...states].sort(), initial,
    final: [...final].sort(),
    transitions: transitions.sort((a, b) =>
      b.priority - a.priority || a.id.localeCompare(b.id)),
  };
}
export function initialState(raw, context = {}) {
  const machine = normalizeMachine(raw);
  return { machine: machine.name, state: machine.initial,
    context: safeClone(context), history: [], revision: 0,
    fingerprint: digest(machine) };
}
export function eligibleTransitions(machine, current, event) {
  const config = normalizeMachine(machine);
  object(current);
  const kind = identifier(event);
  assert(current.fingerprint === digest(config),
    "E_MACHINE_STALE", "Machine definition changed");
  assert(config.states.includes(current.state),
    "E_MACHINE_STATE", "Current state unsupported");
  return config.transitions.filter(t => t.from === current.state &&
    t.event === kind && (t.guard === null ||
      evaluatePredicate(t.guard, current.context)));
}
export function dispatchMachine(raw, current, event, now = 0) {
  const machine = normalizeMachine(raw);
  integer(now, 0, Number.MAX_SAFE_INTEGER);
  const matching = eligibleTransitions(machine, current, event);
  if (!matching.length) {
    return { accepted: false, changed: false,
      state: safeClone(current), reason: "no-permitted-transition" };
  }
  const selected = matching[0];
  const prior = safeClone(current);
  const entry = {
    revision: current.revision + 1,
    from: current.state, to: selected.to,
    event: identifier(event), transition: selected.id,
    at: now, effects: selected.effects,
  };
  assert(prior.history.length < 512, "E_MACHINE_HISTORY",
    "Machine history capacity reached");
  const next = {
    machine: machine.name,
    state: selected.to, context: prior.context,
    revision: entry.revision,
    history: [...prior.history, entry],
    fingerprint: digest(machine),
  };
  return { accepted: true, changed: true,
    state: next, transition: selected.id, effects: selected.effects };
}
export function replayMachine(raw, events, context = {}) {
  const machine = normalizeMachine(raw);
  const inputs = boundedArray(events, 512);
  let state = initialState(machine, context);
  const rejected = [];
  for (const [index, input] of inputs.entries()) {
    object(input);
    const next = dispatchMachine(machine, state,
      input.event, input.at ?? 0);
    if (!next.accepted) {
      rejected.push({ index, event: input.event, reason: next.reason });
      continue;
    }
    state = next.state;
  }
  return { state, rejected,
    complete: machine.final.includes(state.state) };
}
export function verifyMachineHistory(raw, current) {
  const machine = normalizeMachine(raw);
  object(current);
  assert(current.fingerprint === digest(machine),
    "E_MACHINE_STALE", "Machine fingerprint mismatch");
  let at = initialState(machine, current.context);
  for (const entry of boundedArray(current.history, 512)) {
    assert(entry.from === at.state, "E_MACHINE_HISTORY",
      "History previous state mismatch");
    const result = dispatchMachine(machine, at, entry.event, entry.at);
    assert(result.accepted && result.transition === entry.transition &&
      result.state.state === entry.to &&
      result.state.revision === entry.revision, "E_MACHINE_HISTORY",
    "Machine trace diverged");
    at = result.state;
  }
  assert(at.revision === current.revision &&
    at.state === current.state, "E_MACHINE_HISTORY",
    "Final state mismatches history");
  return { verified: true, revisions: at.revision,
    state: at.state, fingerprint: at.fingerprint };
}
export function reachableStates(raw, from = null) {
  const machine = normalizeMachine(raw);
  const origin = from === null ? machine.initial : identifier(from);
  assert(machine.states.includes(origin), "E_MACHINE_STATE",
    "Unknown start state");
  const visited = new Set([origin]);
  const queue = [origin];
  while (queue.length) {
    const current = queue.shift();
    for (const row of machine.transitions.filter(t => t.from === current)) {
      if (visited.has(row.to)) continue;
      visited.add(row.to);
      queue.push(row.to);
    }
  }
  return [...visited].sort();
}
export function deadStates(raw) {
  const machine = normalizeMachine(raw);
  const reachable = new Set(reachableStates(machine));
  return machine.states.filter(state => !reachable.has(state));
}
export function deadEndStates(raw) {
  const machine = normalizeMachine(raw);
  return machine.states.filter(state => !machine.final.includes(state) &&
    !machine.transitions.some(t => t.from === state));
}
export function transitionCoverage(raw, trace) {
  const machine = normalizeMachine(raw);
  const rows = boundedArray(trace, 512);
  const observed = new Set(rows.map(item => item.transition));
  return {
    transitions: machine.transitions.length,
    visited: machine.transitions.filter(t => observed.has(t.id))
      .map(t => t.id),
    missing: machine.transitions.filter(t => !observed.has(t.id))
      .map(t => t.id),
    ratio: machine.transitions.length ?
      machine.transitions.filter(t => observed.has(t.id)).length /
        machine.transitions.length : 1,
  };
}
export function machineDiagnostics(raw) {
  const machine = normalizeMachine(raw);
  const unreachable = deadStates(machine);
  const deadEnds = deadEndStates(machine);
  const ambiguous = [];
  for (const state of machine.states) {
    for (const event of new Set(machine.transitions.filter(t =>
      t.from === state).map(t => t.event))) {
      const same = machine.transitions.filter(t =>
        t.from === state && t.event === event);
      const byPriority = new Map();
      for (const row of same) {
        if (!byPriority.has(row.priority)) byPriority.set(row.priority, []);
        byPriority.get(row.priority).push(row.id);
      }
      for (const [priority, ids] of byPriority) {
        if (ids.length > 1) ambiguous.push({
          state, event, priority, transitions: ids,
        });
      }
    }
  }
  return {
    name: machine.name,
    states: machine.states.length,
    transitions: machine.transitions.length,
    unreachable, deadEnds, ambiguous,
    hasTerminalState: machine.final.length > 0,
    fingerprint: digest(machine),
  };
}
export function minimizeMachine(raw) {
  const machine = normalizeMachine(raw);
  const reachable = new Set(reachableStates(machine));
  return normalizeMachine({
    ...machine,
    states: machine.states.filter(state => reachable.has(state)),
    final: machine.final.filter(state => reachable.has(state)),
    transitions: machine.transitions.filter(row =>
      reachable.has(row.from) && reachable.has(row.to)),
  });
}
export function stateDiagram(raw) {
  const machine = normalizeMachine(raw);
  return {
    name: machine.name,
    nodes: machine.states.map(state => ({
      id: state, initial: state === machine.initial,
      final: machine.final.includes(state),
    })),
    edges: machine.transitions.map(item => ({
      id: item.id, source: item.from, target: item.to,
      label: item.event, guarded: item.guard !== null,
    })),
  };
}
