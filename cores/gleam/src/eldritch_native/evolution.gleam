/// Bounded deterministic parameter mutation; never executable code mutation.
import gleam/int

pub type Genome {
  Genome(
    observation_ms: Int,
    anomaly_threshold: Int,
    attention_budget: Int,
  )
}

pub fn seed() -> Genome {
  Genome(observation_ms: 600_000, anomaly_threshold: 80, attention_budget: 20)
}

fn clamp(value: Int, low: Int, high: Int) -> Int {
  int.min(high, int.max(low, value))
}

fn absolute(value: Int) -> Int {
  case value < 0 {
    True -> 0 - value
    False -> value
  }
}

fn offset(seed_value: Int, span: Int) -> Int {
  case int.modulo(absolute(seed_value), by: span) {
    Ok(value) -> value
    Error(_) -> 0
  }
}

pub fn mutate(genome: Genome, random_seed: Int) -> Genome {
  let observation_shift = { offset(random_seed, 11) - 5 } * 1000
  Genome(
    observation_ms: clamp(
      genome.observation_ms + observation_shift,
      300_000,
      3_600_000,
    ),
    anomaly_threshold: clamp(
      genome.anomaly_threshold + offset(random_seed + 17, 9) - 4,
      50,
      99,
    ),
    attention_budget: clamp(
      genome.attention_budget + offset(random_seed + 37, 7) - 3,
      1,
      100,
    ),
  )
}

pub fn fitness(genome: Genome, events_detected: Int, computation_cost: Int) -> Int {
  let accuracy = int.max(0, events_detected) * 10
  let waste = int.max(0, computation_cost) * 3
  let latency = case genome.observation_ms > 120_000 {
    True -> 20
    False -> 0
  }
  accuracy - waste - latency
}

/// Construct a validated host-supplied genome. The host enforces its policy bounds.
/// This is a plain parameter record: it cannot contain executable code.
pub fn from_values(observation_ms: Int, anomaly_threshold: Int, attention_budget: Int) -> Genome {
  Genome(
    observation_ms: observation_ms,
    anomaly_threshold: anomaly_threshold,
    attention_budget: attention_budget,
  )
}
