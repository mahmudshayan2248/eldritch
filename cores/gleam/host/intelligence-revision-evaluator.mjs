// Evaluate a candidate revision against independently measured outcomes.
// No candidate is applied by this module.
const finite = n => typeof n === "number" && Number.isFinite(n);
export function evaluateRevision(proposal, baseline, candidate, {
  minimumImprovement = 0.05, maximumRegression = 0,
} = {}) {
  if (!proposal || proposal.kind !== "code_revision_proposal" ||
      proposal.applied !== false || !proposal.requiresHumanApproval ||
      !baseline || !candidate ||
      ![baseline.score, candidate.score, baseline.p95Ms, candidate.p95Ms,
        minimumImprovement, maximumRegression].every(finite) ||
      baseline.p95Ms < 0 || candidate.p95Ms < 0 ||
      minimumImprovement < 0 || minimumImprovement > 1 ||
      maximumRegression < 0 || maximumRegression > 1)
    throw Error("Invalid revision evaluation");
  const scoreDelta = candidate.score - baseline.score;
  const latencyRegression = baseline.p95Ms === 0 ?
    (candidate.p95Ms > 0 ? Infinity : 0) :
    (candidate.p95Ms - baseline.p95Ms) / baseline.p95Ms;
  const testsPassed = candidate.testsPassed === true &&
    baseline.testsPassed === true;
  const improved = scoreDelta >= minimumImprovement;
  const latencyAcceptable = latencyRegression <= maximumRegression;
  return {
    schema: 1, proposalSha256: proposal.afterSha256,
    outcome: testsPassed && improved && latencyAcceptable ?
      "eligible_for_operator_review" : "rejected",
    scoreDelta, latencyRegression, testsPassed,
    improved, latencyAcceptable, applied: false,
    requiresHumanApproval: true,
  };
}
