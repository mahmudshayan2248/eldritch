// Bounded offline budget allocation, scenario analysis and spending guardrails.
import {
  assert, boundedArray, digest, finite, identifier,
  integer, object, safeClone,
} from "./primitives.mjs";

export function normalizeAccount(raw) {
  object(raw, "budget account");
  const id = identifier(raw.id);
  const available = integer(raw.available, 0, 1_000_000_000);
  const reserved = integer(raw.reserved ?? 0, 0, available);
  const currency = raw.currency ?? "units";
  assert(["units", "tokens", "milliseconds", "bytes", "credits"].includes(
    currency), "E_BUDGET_UNIT", "Unsupported allocation unit");
  const canBorrow = raw.canBorrow === true;
  return { id, available, reserved, currency, canBorrow };
}
export function normalizeRequest(raw) {
  object(raw, "spending request");
  const id = identifier(raw.id);
  const account = identifier(raw.account);
  const amount = integer(raw.amount, 0, 1_000_000_000);
  const priority = integer(raw.priority ?? 0, -100, 100);
  const group = identifier(raw.group ?? "default");
  const deadline = raw.deadline == null ? null :
    integer(raw.deadline, 0, Number.MAX_SAFE_INTEGER);
  const required = raw.required === true;
  return { id, account, amount, priority,
    group, deadline, required };
}
export function normalizeBudget(raw) {
  object(raw, "budget");
  const accounts = boundedArray(raw.accounts ?? [], 64)
    .map(normalizeAccount);
  const requests = boundedArray(raw.requests ?? [], 256)
    .map(normalizeRequest);
  const names = new Set();
  for (const account of accounts) {
    assert(!names.has(account.id), "E_BUDGET_DUP",
      "Budget account repeated");
    names.add(account.id);
  }
  const requestIds = new Set();
  for (const row of requests) {
    assert(!requestIds.has(row.id), "E_BUDGET_DUP",
      "Spending request repeated");
    assert(names.has(row.account), "E_BUDGET_ACCOUNT",
      "Request references unknown account");
    requestIds.add(row.id);
  }
  return {
    accounts: accounts.sort((a, b) =>
      a.id.localeCompare(b.id)),
    requests: requests.sort((a, b) =>
      a.id.localeCompare(b.id)),
  };
}
export function budgetBalances(raw) {
  const doc = normalizeBudget(raw);
  return doc.accounts.map(account => ({
    id: account.id,
    available: account.available,
    reserved: account.reserved,
    spendable: account.available - account.reserved,
    utilization: account.available ?
      account.reserved / account.available : 0,
    currency: account.currency,
  }));
}
export function approveBudget(raw, options = {}) {
  const doc = normalizeBudget(raw);
  object(options);
  const mode = options.mode ?? "priority";
  assert(["priority", "deadline", "smallest-first",
    "largest-first"].includes(mode), "E_BUDGET_MODE",
    "Unsupported allocation mode");
  const remaining = new Map(doc.accounts.map(account =>
    [account.id, account.available - account.reserved]));
  const compare = (a, b) => {
    if (mode === "deadline") {
      return (a.deadline ?? Number.MAX_SAFE_INTEGER) -
        (b.deadline ?? Number.MAX_SAFE_INTEGER) ||
        b.priority - a.priority || a.id.localeCompare(b.id);
    }
    if (mode === "smallest-first") return a.amount - b.amount ||
      a.id.localeCompare(b.id);
    if (mode === "largest-first") return b.amount - a.amount ||
      a.id.localeCompare(b.id);
    return b.priority - a.priority || a.id.localeCompare(b.id);
  };
  const requests = [...doc.requests].sort(compare);
  const admitted = [];
  const denied = [];
  for (const row of requests) {
    const balance = remaining.get(row.account);
    if (row.amount <= balance) {
      admitted.push({ id: row.id, account: row.account,
        amount: row.amount });
      remaining.set(row.account, balance - row.amount);
    } else {
      denied.push({ id: row.id, account: row.account,
        shortfall: row.amount - balance,
        required: row.required });
    }
  }
  const abortIfRequiredDenied = options.atomicRequired !== false &&
    denied.some(item => item.required);
  return {
    approved: !abortIfRequiredDenied,
    admitted: abortIfRequiredDenied ? [] : admitted,
    denied,
    remaining: Object.fromEntries(abortIfRequiredDenied ?
      doc.accounts.map(account => [account.id,
        account.available - account.reserved]) : remaining),
    manualCommitRequired: true,
    reservationPerformed: false,
  };
}
export function budgetPressure(raw) {
  const budget = normalizeBudget(raw);
  const balances = budgetBalances(budget);
  const demand = new Map(budget.accounts.map(account =>
    [account.id, 0]));
  for (const request of budget.requests) {
    demand.set(request.account,
      demand.get(request.account) + request.amount);
  }
  return balances.map(account => {
    const requested = demand.get(account.id);
    return {
      id: account.id,
      spendable: account.spendable,
      requested,
      shortfall: Math.max(0, requested - account.spendable),
      ratio: account.spendable ?
        requested / account.spendable :
        requested > 0 ? null : 0,
      overcommitted: requested > account.spendable,
    };
  });
}
export function forecastBudget(raw, periods = 12, factor = 1) {
  const budget = normalizeBudget(raw);
  const count = integer(periods, 1, 120);
  const growth = finite(factor);
  assert(growth >= 0 && growth <= 10, "E_BUDGET_FACTOR",
    "Forecast rate out of bounds");
  const balances = budgetBalances(budget);
  return balances.map(account => {
    let projected = account.spendable;
    const history = [];
    const requests = budget.requests.filter(row =>
      row.account === account.id);
    const baseline = requests.reduce((sum, item) =>
      sum + item.amount, 0);
    for (let period = 1; period <= count; period++) {
      const outflow = Math.min(1_000_000_000,
        Math.floor(baseline * Math.pow(growth, period - 1)));
      projected = Math.max(0, projected - outflow);
      history.push({ period, outflow, remaining: projected });
    }
    return { id: account.id, projected: history,
      exhaustedAt: history.find(row => row.remaining === 0)?.period ?? null,
      hypothetical: true };
  });
}
export function budgetSensitivity(raw, multipliers) {
  const budget = normalizeBudget(raw);
  const scenarios = boundedArray(multipliers, 32)
    .map(value => {
      const factor = finite(value);
      assert(factor >= 0 && factor <= 10,
        "E_BUDGET_FACTOR", "Invalid scenario multiplier");
      return factor;
    });
  return scenarios.map(factor => {
    const adjusted = {
      accounts: budget.accounts,
      requests: budget.requests.map(row => ({
        ...row, amount: Math.floor(row.amount * factor),
      })),
    };
    const admission = approveBudget(adjusted);
    return { factor, approved: admission.approved,
      admitted: admission.admitted.length,
      denied: admission.denied.length,
      remaining: admission.remaining };
  });
}
export function groupSpending(raw) {
  const budget = normalizeBudget(raw);
  const groups = new Map();
  for (const request of budget.requests) {
    if (!groups.has(request.group)) {
      groups.set(request.group, {
        group: request.group, count: 0,
        requested: 0, required: 0,
      });
    }
    const entry = groups.get(request.group);
    entry.count++;
    entry.requested += request.amount;
    if (request.required) entry.required++;
  }
  return [...groups.values()].sort((a, b) =>
    b.requested - a.requested || a.group.localeCompare(b.group));
}
export function accountScenario(raw, changes) {
  const budget = normalizeBudget(raw);
  const proposals = object(changes);
  const next = budget.accounts.map(account => {
    if (!Object.hasOwn(proposals, account.id)) return account;
    const value = integer(proposals[account.id], account.reserved,
      1_000_000_000, "proposed capacity");
    return { ...account, available: value };
  });
  for (const name of Object.keys(proposals)) {
    assert(budget.accounts.some(account => account.id === name),
      "E_BUDGET_ACCOUNT", "Unknown account in scenario");
  }
  const proposed = normalizeBudget({ accounts: next,
    requests: budget.requests });
  return { proposed, pressure: budgetPressure(proposed),
    approved: approveBudget(proposed),
    applied: false };
}
export function compareBudgetPlans(first, second) {
  const a = normalizeBudget(first);
  const b = normalizeBudget(second);
  const old = approveBudget(a), next = approveBudget(b);
  const before = new Set(old.admitted.map(item => item.id));
  const after = new Set(next.admitted.map(item => item.id));
  return {
    newlyAdmitted: [...after].filter(id => !before.has(id)).sort(),
    newlyDenied: [...before].filter(id => !after.has(id)).sort(),
    hashBefore: digest(a), hashAfter: digest(b),
    changed: digest(a) !== digest(b),
    externalSpendingPerformed: false,
  };
}
export function budgetAudit(raw) {
  const budget = normalizeBudget(raw);
  const decision = approveBudget(budget);
  const pressure = budgetPressure(budget);
  return {
    accounts: budget.accounts.length,
    proposals: budget.requests.length,
    demanded: budget.requests.reduce((sum, row) =>
      sum + row.amount, 0),
    admitted: decision.admitted.length,
    denied: decision.denied.length,
    pressure,
    unapprovedExternalTransfers: 0,
    fingerprint: digest(budget),
  };
}
