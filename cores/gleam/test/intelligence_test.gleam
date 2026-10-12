import eldritch_native/intelligence

pub fn disabled_model_never_escapes_to_inference_test() {
  let chosen = intelligence.decide(0, 80, False, 100, False)
  assert intelligence.route_name(chosen) == "code"
}

pub fn code_succeeds_without_model_test() {
  let chosen = intelligence.decide(95, 80, True, 100, False)
  assert intelligence.route_name(chosen) == "code"
}

pub fn low_confidence_can_escalate_only_with_budget_test() {
  let eligible = intelligence.decide(20, 80, True, 1, False)
  assert intelligence.route_name(eligible) == "model"
  let exhausted = intelligence.decide(20, 80, True, 0, False)
  assert intelligence.route_name(exhausted) == "code"
}

pub fn quarantined_entities_cannot_escalate_test() {
  let chosen = intelligence.decide(5, 80, True, 100, True)
  assert intelligence.route_name(chosen) == "code"
}
