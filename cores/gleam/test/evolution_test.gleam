import eldritch_native/evolution

pub fn native_genome_has_safe_observation_interval_test() {
  let genome = evolution.seed()
  assert genome.observation_ms >= 300_000
  assert genome.observation_ms <= 3_600_000
  assert genome.anomaly_threshold == 80
  assert genome.attention_budget == 20
}

pub fn mutation_is_deterministic_for_identical_seeds_test() {
  let first = evolution.mutate(evolution.seed(), 379)
  let second = evolution.mutate(evolution.seed(), 379)
  assert first == second
}

pub fn mutation_remains_inside_bounded_parameter_space_test() {
  let first = evolution.from_values(300_000, 50, 1)
  let first = evolution.mutate(first, 1_000_000)
  assert first.observation_ms >= 300_000
  assert first.anomaly_threshold >= 50
  assert first.attention_budget >= 1

  let last = evolution.from_values(3_600_000, 99, 100)
  let last = evolution.mutate(last, 1_000_000)
  assert last.observation_ms <= 3_600_000
  assert last.anomaly_threshold <= 99
  assert last.attention_budget <= 100
}
