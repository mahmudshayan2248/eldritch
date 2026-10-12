/// Classify externally acquired, already validated observations.
/// No network I/O is allowed inside the shared native core.
pub type Finding {
  Unchanged
  New(signal: Int)
  Anomaly(severity: Int)
}

pub fn compare(
  previous_fingerprint: String,
  new_fingerprint: String,
  anomaly_score: Int,
) -> Finding {
  case previous_fingerprint == new_fingerprint {
    True -> Unchanged
    False -> case anomaly_score >= 80 {
      True -> Anomaly(anomaly_score)
      False -> New(anomaly_score)
    }
  }
}

pub fn signal_kind(finding: Finding) -> String {
  case finding {
    Unchanged -> "none"
    New(_) -> "discovery"
    Anomaly(_) -> "alarm"
  }
}

pub fn signal_weight(finding: Finding) -> Int {
  case finding {
    Unchanged -> 0
    New(score) -> score
    Anomaly(score) -> score
  }
}
