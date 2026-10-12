/// The digital organism is a pure state machine, not an AI model.
/// It can be replayed from an append-only event stream on BEAM or Node.
import gleam/int

pub type Phase {
  Awakening
  Awake
  Hibernating
  Quarantined
}

pub type Organism {
  Organism(
    identity: String,
    generation: Int,
    heartbeats: Int,
    energy: Int,
    discoveries: Int,
    alarms: Int,
    phase: Phase,
  )
}

pub type Signal {
  Heartbeat(cost: Int)
  Discovery(weight: Int)
  Alarm(severity: Int)
  Recover(amount: Int)
  Shutdown
}

pub fn birth(identity: String) -> Organism {
  Organism(
    identity: identity,
    generation: 0,
    heartbeats: 0,
    energy: 100,
    discoveries: 0,
    alarms: 0,
    phase: Awakening,
  )
}

pub fn absorb(state: Organism, signal: Signal) -> Organism {
  case signal {
    Heartbeat(cost) -> {
      case state.phase {
        Quarantined -> state
        Hibernating -> state
        _ -> {
          let remaining = int.max(0, state.energy - int.max(0, cost))
          let phase = case remaining {
            0 -> Hibernating
            _ -> Awake
          }
          Organism(
            ..state,
            heartbeats: state.heartbeats + 1,
            energy: remaining,
            phase: phase,
          )
        }
      }
    }
    Discovery(weight) -> {
      case state.phase {
        Quarantined -> state
        Hibernating -> state
        _ -> {
          Organism(
            ..state,
            generation: state.generation + 1,
            discoveries: state.discoveries + 1,
            energy: int.max(0, state.energy - int.max(0, weight)),
          )
        }
      }
    }
    Alarm(severity) -> {
      let phase = case severity >= 80 {
        True -> Quarantined
        False -> state.phase
      }
      Organism(..state, alarms: state.alarms + 1, phase: phase)
    }
    Recover(amount) -> {
      let energy = int.min(100, state.energy + int.max(0, amount))
      let phase = case state.phase {
        Quarantined -> Quarantined
        _ -> case energy > 0 {
          True -> Awake
          False -> Hibernating
        }
      }
      Organism(..state, energy: energy, phase: phase)
    }
    Shutdown -> Organism(..state, phase: Hibernating)
  }
}

pub fn phase_name(phase: Phase) -> String {
  case phase {
    Awakening -> "awakening"
    Awake -> "awake"
    Hibernating -> "hibernating"
    Quarantined -> "quarantined"
  }
}
