// Safe RFC6902-style patch planning with explicit path bounds and immutability.
import { assert, boundedArray, deepEqual, digest, getAt, hasAt,
  integer, isPlain, object, pathSegments, removeAt, safeClone, setAt
} from "./primitives.mjs";

export function normalizePatch(raw) {
  const operations = boundedArray(raw, 512, "JSON patch");
  return operations.map((item, index) => {
    object(item, "patch operation " + index);
    const op = item.op;
    assert(["add", "replace", "remove", "test", "copy", "move"].includes(op),
      "E_PATCH_OP", "Unsupported JSON patch operation");
    const path = pathSegments(item.path);
    const from = item.from === undefined ? null : pathSegments(item.from);
    if (["move", "copy"].includes(op)) {
      assert(from !== null, "E_PATCH_SOURCE", "Missing source path");
    }
    if (["add", "replace", "test"].includes(op)) {
      assert(Object.hasOwn(item, "value"), "E_PATCH_VALUE",
        "Missing patch value");
    }
    return { op, path, from,
      value: Object.hasOwn(item, "value") ? safeClone(item.value) : null };
  });
}
export function applyPatch(document, raw) {
  let state = safeClone(document);
  const applied = [];
  for (const operation of normalizePatch(raw)) {
    const { op, path, from, value } = operation;
    const pointer = path;
    if (op === "test") {
      assert(hasAt(state, pointer) &&
        deepEqual(getAt(state, pointer), value), "E_PATCH_TEST",
        "Patch precondition failed");
    } else if (op === "remove") {
      state = removeAt(state, pointer);
    } else if (op === "replace") {
      assert(hasAt(state, pointer), "E_PATCH_PATH",
        "Replace target missing");
      state = setAt(state, pointer, value, { existingOnly: true });
    } else if (op === "add") {
      state = setAt(state, pointer, value, { append: true });
    } else if (op === "copy") {
      assert(hasAt(state, from), "E_PATCH_SOURCE",
        "Copy source missing");
      state = setAt(state, pointer, getAt(state, from), { append: true });
    } else if (op === "move") {
      const source = getAt(state, from);
      assert(hasAt(state, from), "E_PATCH_SOURCE",
        "Move source missing");
      assert(from.join("/") !== path.join("/"), "E_PATCH_MOVE",
        "Cannot move a path into itself");
      assert(!path.join("/").startsWith(from.join("/") + "/"),
        "E_PATCH_MOVE", "Cannot move a node into its descendant");
      state = removeAt(state, from);
      state = setAt(state, pointer, source, { append: true });
    }
    applied.push(op);
  }
  return { value: safeClone(state), applied,
    count: applied.length, fingerprint: digest(state) };
}
export function diffDocuments(before, after, basePath = []) {
  const first = safeClone(before);
  const second = safeClone(after);
  const output = [];
  const walk = (a, b, path) => {
    if (deepEqual(a, b)) return;
    if (isPlain(a) && isPlain(b)) {
      for (const key of Object.keys(a).sort()) {
        if (!Object.hasOwn(b, key)) output.push({
          op: "remove", path: [...path, key],
        });
      }
      for (const key of Object.keys(b).sort()) {
        if (!Object.hasOwn(a, key)) output.push({
          op: "add", path: [...path, key], value: safeClone(b[key]),
        });
        else walk(a[key], b[key], [...path, key]);
      }
      return;
    }
    output.push({ op: "replace", path, value: safeClone(b) });
  };
  walk(first, second, basePath);
  assert(output.length <= 512, "E_PATCH_SIZE", "Diff too large");
  return output;
}
export function verifyPatch(before, after, patch) {
  const applied = applyPatch(before, patch);
  return { valid: deepEqual(applied.value, after),
    expected: digest(after), actual: applied.fingerprint };
}
export function invertPatch(before, patch) {
  const original = safeClone(before);
  const applied = applyPatch(original, patch);
  return diffDocuments(applied.value, original);
}
export function composePatches(initial, patches) {
  const stages = boundedArray(patches, 64);
  let current = safeClone(initial);
  const proofs = [];
  for (const patch of stages) {
    const result = applyPatch(current, patch);
    current = result.value;
    proofs.push({ count: result.count, hash: result.fingerprint });
  }
  return { final: current, proof: proofs,
    composed: diffDocuments(initial, current) };
}
export function createOptimisticPatch(before, after) {
  const base = safeClone(before);
  const next = safeClone(after);
  return { baseHash: digest(base), patch: diffDocuments(base, next),
    expectedHash: digest(next) };
}
export function applyOptimisticPatch(current, plan) {
  object(plan);
  const original = safeClone(current);
  assert(plan.baseHash === digest(original), "E_PATCH_STALE",
    "Optimistic patch base changed");
  const result = applyPatch(original, plan.patch);
  assert(result.fingerprint === plan.expectedHash, "E_PATCH_HASH",
    "Optimistic patch output drifted");
  return result.value;
}
export function pathOverlap(left, right) {
  const a = pathSegments(left);
  const b = pathSegments(right);
  return a.every((part, index) => b[index] === part) ||
    b.every((part, index) => a[index] === part);
}
export function conflictingPatches(first, second) {
  const a = normalizePatch(first);
  const b = normalizePatch(second);
  const conflicts = [];
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (pathOverlap(a[i].path, b[j].path)) {
        conflicts.push({ left: i, right: j,
          path: a[i].path });
      }
    }
  }
  return conflicts;
}
export function threeWayMerge(base, ours, theirs) {
  const parent = safeClone(base);
  const left = safeClone(ours);
  const right = safeClone(theirs);
  if (deepEqual(left, right)) return { merged: true,
    value: left, conflicts: [] };
  if (deepEqual(parent, left)) return { merged: true,
    value: right, conflicts: [] };
  if (deepEqual(parent, right)) return { merged: true,
    value: left, conflicts: [] };
  const leftDiff = diffDocuments(parent, left);
  const rightDiff = diffDocuments(parent, right);
  const overlaps = conflictingPatches(leftDiff, rightDiff);
  if (overlaps.length) {
    return { merged: false, value: null, conflicts: overlaps };
  }
  const partial = applyPatch(parent, leftDiff);
  const combined = applyPatch(partial.value, rightDiff);
  return { merged: true, value: combined.value, conflicts: [] };
}
export function patchSummary(patch) {
  const operations = normalizePatch(patch);
  const counts = {};
  for (const entry of operations) {
    counts[entry.op] = (counts[entry.op] ?? 0) + 1;
  }
  return {
    total: operations.length,
    counts,
    paths: operations.map(item => item.path),
    digest: digest(operations),
  };
}
export function rewritePatchPaths(raw, prefix) {
  const operations = normalizePatch(raw);
  const parts = pathSegments(prefix);
  return operations.map(item => ({
    ...item,
    path: [...parts, ...item.path],
    from: item.from === null ? null : [...parts, ...item.from],
  }));
}
export function patchHistory(initial, steps) {
  const actions = boundedArray(steps, 128);
  const states = [{ step: 0, hash: digest(initial), state: safeClone(initial) }];
  let current = safeClone(initial);
  for (let index = 0; index < actions.length; index++) {
    const result = applyPatch(current, actions[index]);
    current = result.value;
    states.push({ step: index + 1, hash: result.fingerprint,
      state: current });
  }
  return states;
}
