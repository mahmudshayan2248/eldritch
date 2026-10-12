/// A pure, restart-safe scheduler model. Late periods are coalesced.
import gleam/int

pub type Rhythm {
  Rhythm(
    name: String,
    interval_ms: Int,
    next_due_ms: Int,
    enabled: Bool,
  )
}

pub fn create(name: String, start_ms: Int, interval_ms: Int) -> Rhythm {
  Rhythm(
    name: name,
    interval_ms: int.max(1000, interval_ms),
    next_due_ms: start_ms,
    enabled: True,
  )
}

pub fn due(rhythm: Rhythm, now_ms: Int) -> Bool {
  rhythm.enabled && now_ms >= rhythm.next_due_ms
}

pub fn advance(rhythm: Rhythm, now_ms: Int) -> Rhythm {
  case due(rhythm, now_ms) {
    False -> rhythm
    True -> {
      let elapsed = now_ms - rhythm.next_due_ms
      let periods = case int.divide(elapsed, by: rhythm.interval_ms) {
        Ok(value) -> value + 1
        Error(_) -> 1
      }
      Rhythm(
        ..rhythm,
        next_due_ms: rhythm.next_due_ms + periods * rhythm.interval_ms,
      )
    }
  }
}

pub fn pause(rhythm: Rhythm) -> Rhythm {
  Rhythm(..rhythm, enabled: False)
}

pub fn resume(rhythm: Rhythm) -> Rhythm {
  Rhythm(..rhythm, enabled: True)
}
