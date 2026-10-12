/// Pure and portable Phase 6 AI escalation gate.
//// No inference provider, network transport or persistent state in Gleam.
pub type Route {
  CodeOnly
  LocalModel
}

pub fn decide(
  rules_confidence: Int,
  minimum_confidence: Int,
  owner_enabled: Bool,
  remaining_budget: Int,
  quarantined: Bool,
) -> Route {
  case owner_enabled, remaining_budget > 0,
    rules_confidence < minimum_confidence, quarantined {
    True, True, True, False -> LocalModel
    _, _, _, _ -> CodeOnly
  }
}

pub fn route_name(route: Route) -> String {
  case route {
    CodeOnly -> "code"
    LocalModel -> "model"
  }
}
