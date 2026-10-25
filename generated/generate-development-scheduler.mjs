// ELDRITCH-generated development scheduler: balanced policy.
export const policy = Object.freeze({
  "name": "balanced",
  "novelty": 2.4,
  "failures": 0.75,
  "dependency": 0.9
});
function validId(value) {
  return typeof value === 'string' && (/^[a-z][a-z0-9:_-]{0,79}$/).test(value);
}
function normalizeLimits(options) {
  const maxBatch = options.maxBatch ?? 8;
  const maxRisk = options.maxRisk ?? 0.75;
  const cpuBudget = options.cpuBudget ?? 8;
  const memoryMb = options.memoryMb ?? 1024;
  if (!Number.isInteger(maxBatch) || maxBatch < 1 || maxBatch > 32 || !Number.isFinite(maxRisk) || maxRisk < 0 || maxRisk > 1 || !Number.isFinite(cpuBudget) || cpuBudget < 1 || cpuBudget > 32 || !Number.isFinite(memoryMb) || memoryMb < 64 || memoryMb > 8192) throw Error('Invalid scheduling budget');
  return {
    maxBatch,
    maxRisk,
    cpuBudget,
    memoryMb
  };
}
function summarizeHistory(events) {
  if (!Array.isArray(events) || events.length > 20000) throw Error('Invalid experiment history');
  const completed = new Set(), exhausted = new Set(), failures = new Map();
  const domains = new Map(), seen = new Set();
  for (const event of events) {
    if (!event || typeof event.type !== 'string') throw Error('Invalid event');
    if (event.type === 'accepted' && validId(event.objective?.id)) {
      completed.add(event.objective.id);
      const domain = event.objective.contract?.domain ?? 'system';
      if (typeof domain !== 'string' || domain.length > 64) throw Error('Invalid objective domain');
      domains.set(domain, (domains.get(domain) ?? 0) + 1);
    } else if (event.type === 'exhausted' && validId(event.id)) {
      exhausted.add(event.id);
    } else if (event.type === 'rejected' && validId(event.objective?.id)) {
      const id = event.objective.id;
      failures.set(id, (failures.get(id) ?? 0) + 1);
    }
  }
  return {
    completed,
    exhausted,
    failures,
    domains
  };
}
function dependenciesOf(objective) {
  const requires = objective.requires ?? [];
  if (!Array.isArray(requires) || requires.length > 64 || !requires.every(validId)) throw Error('Invalid objective dependencies');
  return requires;
}
function scoreCandidate(objective, history, limits) {
  if (!validId(objective.id) || !Number.isFinite(objective.benefit) || !Number.isFinite(objective.risk ?? 0.1) || (objective.risk ?? 0.1) < 0 || (objective.risk ?? 0.1) > 1 || !Number.isFinite(objective.cost ?? 1) || (objective.cost ?? 1) < 0) throw Error('Invalid objective contract');
  const risk = objective.risk ?? 0.1;
  const cost = objective.cost ?? 1;
  const domain = objective.contract?.domain ?? 'system';
  const misses = dependenciesOf(objective).filter(dep => !history.completed.has(dep));
  if (history.completed.has(objective.id)) return {
    status: 'accepted'
  };
  if (history.exhausted.has(objective.id)) return {
    status: 'exhausted'
  };
  if (misses.length) return {
    status: 'dependencies',
    missing: misses
  };
  if (risk > limits.maxRisk) return {
    status: 'risk'
  };
  const scarcity = 1 / (1 + (history.domains.get(domain) ?? 0));
  const retry = history.failures.get(objective.id) ?? 0;
  const score = objective.benefit * (1 - risk) - cost + policy.novelty * scarcity - policy.failures * retry + policy.dependency * dependenciesOf(objective).length;
  return {
    status: 'eligible',
    score,
    domain,
    attempts: retry,
    risk,
    cost
  };
}
export function scheduleObjectives(objectives, events = [], options = {}) {
  if (!Array.isArray(objectives) || objectives.length > 512) throw Error('Invalid development objective list');
  const limits = normalizeLimits(options);
  const history = summarizeHistory(events);
  const eligible = [], skipped = [], ids = new Set();
  for (const objective of objectives) {
    if (!objective || !validId(objective.id) || ids.has(objective.id)) throw Error('Missing or duplicate objective ID');
    ids.add(objective.id);
    const analysis = scoreCandidate(objective, history, limits);
    if (analysis.status === 'eligible') eligible.push({
      id: objective.id,
      score: analysis.score,
      domain: analysis.domain,
      attempts: analysis.attempts,
      risk: analysis.risk,
      cost: analysis.cost,
      cpu: objective.resources?.cpu ?? 1,
      memoryMb: objective.resources?.memoryMb ?? 128
    }); else skipped.push({
      id: objective.id,
      reason: analysis.status,
      ...analysis.missing ? {
        missing: analysis.missing
      } : {}
    });
  }
  eligible.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, 'en'));
  let cpuUsed = 0, peakMemory = 0;
  const queue = [];
  for (const candidate of eligible) {
    if (queue.length >= limits.maxBatch) break;
    if (!Number.isFinite(candidate.cpu) || candidate.cpu <= 0 || !Number.isFinite(candidate.memoryMb) || candidate.memoryMb <= 0 || candidate.cpu > limits.cpuBudget || candidate.memoryMb > limits.memoryMb || cpuUsed + candidate.cpu > limits.cpuBudget) {
      skipped.push({
        id: candidate.id,
        reason: 'resource-budget'
      });
      continue;
    }
    queue.push(candidate);
    cpuUsed += candidate.cpu;
    peakMemory = Math.max(peakMemory, candidate.memoryMb);
  }
  return {
    schema: 1,
    engine: 'eldritch-generated-development-scheduler',
    policy: policy.name,
    selected: queue[0]?.id ?? null,
    queue,
    skipped,
    resources: {
      cpuUsed,
      peakMemory
    },
    summary: {
      submitted: objectives.length,
      eligible: eligible.length,
      scheduled: queue.length,
      skipped: skipped.length
    }
  };
}
