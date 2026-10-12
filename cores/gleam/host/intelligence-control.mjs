// Private phase-6 decision gate. All inference is opt-in, benchmarked, and
// falls back to deterministic code without threatening runtime persistence.
// No raw input texts or local-model responses are saved.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { status as organismStatus } from "./runtime.mjs";
import { readInterlock, assertRunning } from "./resilience-state.mjs";
import * as typedGate from "../build/dev/javascript/eldritch_native/eldritch_native/intelligence.mjs";
import { dataDirectory, readJsonFile, writeAtomicJSON, withExclusive } from "./store.mjs";
import {
  BENCHMARK, MIN_RULE_CONFIDENCE, classifyCode, benchmarkCode,
  validateText, RULE_VERSION, validateLabel,
} from "./intelligence-rules.mjs";
import { inferLocalLabel, validateModelName, validatePort } from "./intelligence-local.mjs";

const MAX_CALLS_DAY = 24;
const MAX_AUDIT = 256;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const configFile = dir => join(dir, "intelligence-state.json");
const benchHash = hash(JSON.stringify(BENCHMARK));

function defaults() {
  return {
    schema: 1,
    enabled: false,
    model: null,
    port: 11434,
    dailyLimit: MAX_CALLS_DAY,
    quotaDay: "1970-01-01",
    usedToday: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastBenchmark: null,
    benchmarkLease: null,
    audit: [],
  };
}

function utcDay(now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid intelligence clock");
  return new Date(now).toISOString().slice(0, 10);
}

function validAudit(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_AUDIT) {
    throw Error("Intelligence audit capacity exceeded or corrupt");
  }
  let parent = "0".repeat(64);
  for (const [index, entry] of entries.entries()) {
    const { hash: signature, ...body } = entry;
    if (body.index !== index + 1 || body.previous !== parent ||
        signature !== hash(JSON.stringify(body))) {
      throw Error("Intelligence audit integrity mismatch");
    }
    parent = signature;
  }
}

function readState(directory) {
  const path = configFile(directory);
  if (!existsSync(path)) return defaults();
  const state = readJsonFile(path, "Intelligence state");
  if (!state || state.schema !== 1 ||
      typeof state.enabled !== "boolean" ||
      (state.model !== null && validateModelName(state.model) !== state.model) ||
      !Number.isSafeInteger(state.usedToday) ||
      state.usedToday < 0 || state.usedToday > MAX_CALLS_DAY ||
      !Number.isSafeInteger(state.dailyLimit) ||
      state.dailyLimit < 1 || state.dailyLimit > MAX_CALLS_DAY ||
      (state.benchmarkLease !== null &&
        (!state.benchmarkLease ||
         typeof state.benchmarkLease.id !== "string" ||
         !Number.isSafeInteger(state.benchmarkLease.expiresAt))) ||
      !Number.isSafeInteger(state.consecutiveFailures) ||
      state.consecutiveFailures < 0 || state.consecutiveFailures > 3 ||
      !Number.isSafeInteger(state.circuitOpenUntil) ||
      state.circuitOpenUntil < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(state.quotaDay)) {
    throw Error("Intelligence state validation failed");
  }
  validatePort(state.port);
  validAudit(state.audit);
  return state;
}

function history(state, action, details = null, now = Date.now()) {
  if (state.audit.length >= MAX_AUDIT) throw Error("Intelligence audit requires archival");
  const previous = state.audit.at(-1)?.hash ?? "0".repeat(64);
  const body = {
    index: state.audit.length + 1, at: now, action, details, previous,
  };
  state.audit.push({ ...body, hash: hash(JSON.stringify(body)) });
}

function locked(directory, fn) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return withExclusive(directory, () => {
    const state = readState(directory);
    const result = fn(state);
    writeAtomicJSON(configFile(directory), state);
    return result;
  });
}

function refreshDay(state, now) {
  const current = utcDay(now);
  if (current > state.quotaDay) {
    state.quotaDay = current;
    state.usedToday = 0;
  }
}

function reserveCall(directory, now) {
  return locked(directory, state => {
    assertRunning(directory, "local-model-inference");
    refreshDay(state, now);
    if (state.usedToday >= state.dailyLimit) {
      return { admitted: false, reason: "daily-model-budget-exhausted" };
    }
    if (state.circuitOpenUntil > now) {
      return { admitted: false, reason: "circuit-breaker-open" };
    }
    state.usedToday++;
    return {
      admitted: true, model: state.model,
      port: state.port, usedToday: state.usedToday,
    };
  });
}

function noteFailure(directory, now) {
  return locked(directory, state => {
    state.consecutiveFailures = Math.min(3, state.consecutiveFailures + 1);
    if (state.consecutiveFailures >= 3) {
      state.circuitOpenUntil = now + 60_000;
      history(state, "model-circuit-open", { failures: 3 }, now);
    }
    return state.consecutiveFailures;
  });
}

function noteSuccess(directory) {
  return locked(directory, state => {
    assertRunning(directory, "accept-local-model-result");
    state.consecutiveFailures = 0;
    state.circuitOpenUntil = 0;
    return true;
  });
}

function benchmarkStillValid(state, now = Date.now()) {
  const report = state.lastBenchmark;
  return Boolean(
    report && report.passed &&
    report.model === state.model && report.port === state.port &&
    report.rules === RULE_VERSION && report.fixtureHash === benchHash &&
    report.completedAt <= now && report.completedAt >= now - MAX_AGE_MS,
  );
}

export function intelligenceStatus(directory = dataDirectory(), now = Date.now()) {
  const state = readState(directory);
  const current = utcDay(now);
  return {
    schema: 1, enabled: state.enabled, model: state.model,
    port: state.port, codeFirst: true,
    modelTasks: ["topic-classification"],
    remainingCallsToday: state.dailyLimit -
      (state.quotaDay === current ? state.usedToday : 0),
    circuitOpen: state.circuitOpenUntil > now,
    recentBenchmarkPassed: benchmarkStillValid(state, now),
    benchmark: state.lastBenchmark,
    auditCount: state.audit.length,
  };
}

export function intelligenceAudit(directory = dataDirectory()) {
  return readState(directory).audit.slice(-30);
}

export function capabilityGap() {
  const baseline = benchmarkCode();
  return {
    task: "topic-classification",
    mode: "deterministic-code-only",
    baseline,
    limitations: [
      "Misses synonyms and unseen domain-specific expressions",
      "Cannot infer nuanced intent or cross-sentence relations reliably",
      "Rule confidence is heuristic and is not calibrated probability",
    ],
    optionalAdapter: "ollama-loopback",
    adapterEnabledByDefault: false,
    note: "Fixed fixtures assess rules only; real labeled workloads are needed to validate usefulness.",
  };
}

export function configureLocalModel(directory, name, port = 11434) {
  validateModelName(name);
  validatePort(port);
  return locked(directory, state => {
    assertRunning(directory, "configure-local-ai");
    if (state.enabled) throw Error("Disable the local model before changing it");
    if (state.benchmarkLease) throw Error("A benchmark is in progress");
    state.model = name;
    state.port = Number(port);
    state.lastBenchmark = null;
    state.consecutiveFailures = 0;
    state.circuitOpenUntil = 0;
    history(state, "configure-local-model", { model: name, port: state.port });
    return { enabled: false, model: name, port: state.port };
  });
}

export async function benchmarkLocal(directory, {
  fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 4000,
} = {}) {
  const ticket = randomUUID();
  // Persist a single-owner benchmark lease BEFORE connecting to the model.
  // A failed or interrupted evaluation revokes any previous promotion evidence.
  const initial = locked(directory, state => {
    assertRunning(directory, "start-model-benchmark");
    if (state.enabled) throw Error("Disable AI before running a new benchmark");
    if (!state.model) throw Error("Configure an explicitly installed local model first");
    if (state.benchmarkLease && state.benchmarkLease.expiresAt > now) {
      throw Error("A local benchmark is already in progress");
    }
    state.lastBenchmark = null;
    state.benchmarkLease = { id: ticket, expiresAt: now + 300_000 };
    history(state, "benchmark-start", { model: state.model }, now);
    return { model: state.model, port: state.port };
  });
  try {
  const benchmark = benchmarkCode();
  let remoteCalls = 0, failedCalls = 0, elapsedTotal = 0;
  const runPartition = async (name, data) => {
    let correct = 0;
    for (const sample of data) {
      const baseline = classifyCode(sample.text);
      let label = baseline.label;
      if (baseline.confidence < MIN_RULE_CONFIDENCE) {
        const reservation = reserveCall(directory, now);
        if (!reservation.admitted) {
          throw Error("Model benchmark blocked: " + reservation.reason);
        }
        remoteCalls++;
        try {
          const inferred = await inferLocalLabel(sample.text, {
            model: initial.model, port: initial.port,
            timeoutMs, fetchImpl,
          });
          elapsedTotal += inferred.elapsedMs;
          label = inferred.label;
          noteSuccess(directory);
        } catch (error) {
          failedCalls++;
          noteFailure(directory, now);
          throw Error("Model benchmark aborted: " + String(error.message).slice(0, 150));
        }
      }
      correct += Number(label === sample.expected);
    }
    return {
      total: data.length, correct,
      accuracy: Number((correct / data.length).toFixed(3)),
    };
  };

  const train = await runPartition("train", BENCHMARK.training);
  const holdout = await runPartition("holdout", BENCHMARK.holdout);
  const passed = failedCalls === 0 &&
    holdout.correct >= benchmark.holdout.correct + 1 &&
    train.correct >= benchmark.train.correct &&
    remoteCalls > 0;
  const report = {
    model: initial.model, port: initial.port,
    rules: RULE_VERSION, fixtureHash: benchHash,
    baseline: { train: benchmark.train, holdout: benchmark.holdout },
    candidate: { train, holdout },
    calls: remoteCalls, failedCalls,
    avgLatencyMs: remoteCalls ? Math.ceil(elapsedTotal / remoteCalls) : 0,
    completedAt: now, passed,
    reason: passed ? "measured-holdout-improvement" :
      "no-measurable-heldout-gain-or-regression",
  };
  return locked(directory, state => {
    assertRunning(directory, "finish-model-benchmark");
    if (state.enabled || state.model !== initial.model || state.port !== initial.port ||
        state.benchmarkLease?.id !== ticket ||
        state.benchmarkLease.expiresAt < now) {
      throw Error("Model configuration or benchmark lease changed; no approval granted");
    }
    state.benchmarkLease = null;
    state.lastBenchmark = report;
    history(state, "benchmark-local-model", {
      model: report.model, passed, holdoutBaseline: benchmark.holdout.correct,
      holdoutCandidate: holdout.correct, calls: remoteCalls,
    }, now);
    return report;
  });
  } catch (error) {
    locked(directory, state => {
      if (state.benchmarkLease?.id === ticket) {
        state.benchmarkLease = null;
        state.lastBenchmark = null;
        history(state, "benchmark-failed", {
          model: initial.model, reason: "evaluation-aborted",
        }, now);
      }
    });
    throw error;
  }
}

export function enableLocalModel(directory, acknowledgement, now = Date.now()) {
  if (acknowledgement !== "I_APPROVE_LOCAL_AI") {
    throw Error("Explicit I_APPROVE_LOCAL_AI acknowledgement is required");
  }
  return locked(directory, state => {
    assertRunning(directory, "enable-local-ai");
    if (state.benchmarkLease || !state.model || !benchmarkStillValid(state, now)) {
      throw Error("Recent passing measured benchmark required before enabling local AI");
    }
    state.enabled = true;
    history(state, "enable-local-ai", {
      model: state.model, fixtureHash: benchHash,
    }, now);
    return { enabled: true, model: state.model, scope: "explicit-classification-only" };
  });
}

export function disableLocalModel(directory = dataDirectory(), now = Date.now()) {
  return locked(directory, state => {
    state.enabled = false;
    state.benchmarkLease = null;
    state.circuitOpenUntil = 0;
    state.consecutiveFailures = 0;
    history(state, "disable-local-ai", null, now);
    return { enabled: false, fallback: "deterministic-code" };
  });
}

export async function classifyIntelligence(text, {
  directory = dataDirectory(), now = Date.now(),
  fetchImpl = globalThis.fetch, timeoutMs = 4000,
} = {}) {
  validateText(text);
  const baseline = classifyCode(text);
  const state = readState(directory);
  const safety = readInterlock(directory);
  if (safety.mode !== "running") return {
    label: baseline.label, provider: "rules",
    confidence: baseline.confidence, fallback: true,
    reason: "operator-interlock", modelInvoked: false,
  };
  const quotaLeft = state.quotaDay === utcDay(now) ?
    state.dailyLimit - state.usedToday : state.dailyLimit;
  const quarantined = organismStatus(directory).quarantine;
  const route = typedGate.route_name(typedGate.decide(
    baseline.confidence, MIN_RULE_CONFIDENCE,
    state.enabled, quotaLeft, quarantined,
  ));
  if (route === "code") {
    const blocked = state.enabled && baseline.confidence < MIN_RULE_CONFIDENCE;
    const reason = !blocked ? undefined :
      quarantined ? "entity-quarantined" : "daily-model-budget-exhausted";
    return {
      label: baseline.label, provider: "rules",
      confidence: baseline.confidence, fallback: blocked,
      ...(reason ? { reason } : {}),
      modelInvoked: false,
    };
  }
  let reservation;
  try {
    reservation = reserveCall(directory, now);
  } catch (error) {
    if (readInterlock(directory).mode === "running") throw error;
    return {
      label: baseline.label, provider: "rules",
      confidence: baseline.confidence, fallback: true,
      reason: "operator-interlock", modelInvoked: false,
    };
  }
  if (!reservation.admitted) {
    return {
      label: baseline.label, provider: "rules",
      confidence: baseline.confidence, fallback: true,
      reason: reservation.reason, modelInvoked: false,
    };
  }
  try {
    const inferred = await inferLocalLabel(text, {
      model: reservation.model, port: reservation.port,
      fetchImpl, timeoutMs,
    });
    // If emergency stop occurred while awaiting the local model, discard its output.
    if (readInterlock(directory).mode !== "running") return {
      label: baseline.label, provider: "rules", confidence: baseline.confidence,
      fallback: true, reason: "operator-interlock", modelInvoked: true,
    };
    noteSuccess(directory);
    return {
      label: inferred.label, provider: inferred.provider,
      confidence: null, fallback: false,
      modelInvoked: true, elapsedMs: inferred.elapsedMs,
      estimatedLocalTokens: inferred.tokens,
      // Model output is ADVISORY; it cannot approve actions or change state.
      decisionAuthority: "classification-only",
    };
  } catch (error) {
    if (readInterlock(directory).mode !== "running") return {
      label: baseline.label, provider: "rules", confidence: baseline.confidence,
      fallback: true, modelInvoked: true, reason: "operator-interlock",
    };
    noteFailure(directory, now);
    return {
      label: baseline.label, provider: "rules",
      confidence: baseline.confidence, fallback: true,
      modelInvoked: true, reason: "local-model-failed-or-invalid",
    };
  }
}
