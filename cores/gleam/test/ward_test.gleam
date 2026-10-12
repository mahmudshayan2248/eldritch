import eldritch_native/ward
import eldritch_native/observatory
import eldritch_native/evolution

pub fn publication_requires_owner_approval_test() {
  assert ward.adjudicate(ward.Publish, False) == ward.NeedsApproval
  assert ward.adjudicate(ward.Publish, True) == ward.Allowed
  assert ward.adjudicate(ward.ConnectNewHost, False) == ward.NeedsApproval
}

pub fn arbitrary_commands_are_rejected_test() {
  assert !ward.permit_command("arbitrary_shell", True)
  assert ward.permit_command("observe", False)
  assert !ward.permit_command("modify", False)
}

pub fn observatory_classifies_without_network_test() {
  assert observatory.compare("same", "same", 100) == observatory.Unchanged
  assert observatory.compare("old", "new", 99) == observatory.Anomaly(99)
  assert observatory.signal_kind(observatory.New(20)) == "discovery"
}

pub fn genome_mutation_respects_caps_test() {
  let seed = evolution.seed()
  let candidate = evolution.mutate(seed, 1_000_000)
  assert candidate.attention_budget >= 1
  assert candidate.attention_budget <= 100
  assert candidate.anomaly_threshold >= 50
  assert candidate.observation_ms >= 10_000
  assert evolution.mutate(seed, 15) == evolution.mutate(seed, 15)
}
