/// Runtime-neutral entrypoint exported to BEAM and JavaScript.
import gleam/int
import eldritch_native/organism
import eldritch_native/ward

pub fn birth(identity: String) -> organism.Organism {
  organism.birth(identity)
}

pub fn apply_event(
  state: organism.Organism,
  event_kind: String,
  magnitude: Int,
) -> organism.Organism {
  let signal = case event_kind {
    "heartbeat" -> Ok(organism.Heartbeat(magnitude))
    "discovery" -> Ok(organism.Discovery(magnitude))
    "alarm" -> Ok(organism.Alarm(magnitude))
    "recover" -> Ok(organism.Recover(magnitude))
    "shutdown" -> Ok(organism.Shutdown)
    _ -> Error(Nil)
  }
  case signal {
    Ok(action) -> organism.absorb(state, action)
    Error(_) -> state
  }
}

pub fn permit_command(command: String, owner_approved: Bool) -> Bool {
  ward.permit_command(command, owner_approved)
}

pub fn status_line(state: organism.Organism) -> String {
  "identity=" <> state.identity
  <> " phase=" <> organism.phase_name(state.phase)
  <> " generation=" <> int.to_string(state.generation)
  <> " energy=" <> int.to_string(state.energy)
  <> " heartbeats=" <> int.to_string(state.heartbeats)
  <> " discoveries=" <> int.to_string(state.discoveries)
  <> " alarms=" <> int.to_string(state.alarms)
}

pub fn is_quarantined(state: organism.Organism) -> Bool {
  state.phase == organism.Quarantined
}
