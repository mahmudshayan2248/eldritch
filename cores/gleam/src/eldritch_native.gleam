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

//// Phase 10 typed state hydration: the only constructor exposed to checkpoint
//// adapters. JSON is validated in the host before passing primitive fields.
//// No serialized language-runtime object is ever directly deserialized.
pub fn checkpoint_phase(state: organism.Organism) -> String {
  organism.phase_name(state.phase)
}

pub fn hydrate_checkpoint(
  identity: String,
  generation: Int,
  heartbeats: Int,
  energy: Int,
  discoveries: Int,
  alarms: Int,
  phase: String,
) -> Result(organism.Organism, Nil) {
  let phase_value = case phase {
    "awakening" -> Ok(organism.Awakening)
    "awake" -> Ok(organism.Awake)
    "hibernating" -> Ok(organism.Hibernating)
    "quarantined" -> Ok(organism.Quarantined)
    _ -> Error(Nil)
  }
  case
    identity != "" && generation >= 0 && heartbeats >= 0
    && energy >= 0 && energy <= 100 && discoveries >= 0 && alarms >= 0
    && generation == discoveries
  {
    False -> Error(Nil)
    True ->
      case phase_value {
        Error(_) -> Error(Nil)
        Ok(p) ->
          Ok(organism.Organism(
            identity: identity,
            generation: generation,
            heartbeats: heartbeats,
            energy: energy,
            discoveries: discoveries,
            alarms: alarms,
            phase: p,
          ))
      }
  }
}

//// A stable typed adapter: callers must not inspect implementation-specific
//// methods or constructor names of the compiled JavaScript Result objects.
pub fn checkpoint_result_ok(result: Result(organism.Organism, Nil)) -> Bool {
  case result {
    Ok(_) -> True
    Error(_) -> False
  }
}

//// Extract through Gleam's own result pattern matching. The Error branch
//// provides a deterministic invalid sentinel and is never called by the
//// host unless checkpoint_result_ok returned True first.
pub fn checkpoint_result_state(result: Result(organism.Organism, Nil)) -> organism.Organism {
  case result {
    Ok(state) -> state
    Error(_) -> organism.birth("")
  }
}

//// Bump this version when the deterministic event transition semantics or
//// typed organism representation change. Older cached state must then be
//// explicitly rebuilt by full replay rather than silently hydrated.
pub fn checkpoint_semantics_version() -> Int {
  1
}
