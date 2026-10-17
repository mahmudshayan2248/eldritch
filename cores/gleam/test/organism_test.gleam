import gleam/list
import eldritch_native
import eldritch_native/organism

pub fn birth_is_deterministic_test() {
  let state = organism.birth("eldritch-1")
  assert state.identity == "eldritch-1"
  assert state.energy == 100
  assert state.generation == 0
  assert organism.phase_name(state.phase) == "awakening"
}

pub fn replay_produces_identical_state_test() {
  let first = eldritch_native.birth("entity")
  let first = eldritch_native.apply_event(first, "heartbeat", 2)
  let first = eldritch_native.apply_event(first, "discovery", 5)
  let second = eldritch_native.birth("entity")
  let second = eldritch_native.apply_event(second, "heartbeat", 2)
  let second = eldritch_native.apply_event(second, "discovery", 5)
  assert first == second
  assert first.generation == 1
  assert first.energy == 93
}

pub fn severe_alarm_requires_manual_clearance_test() {
  let state = organism.birth("eldritch")
  let state = organism.absorb(state, organism.Alarm(90))
  assert eldritch_native.is_quarantined(state)
  let ignored = organism.absorb(state, organism.Discovery(1))
  assert ignored.generation == 0
  let rested = organism.absorb(state, organism.Recover(20))
  assert eldritch_native.is_quarantined(rested)
}

pub fn hibernation_is_enforced_test() {
  let state = organism.birth("e")
  let state = organism.absorb(state, organism.Heartbeat(101))
  assert state.energy == 0
  assert organism.phase_name(state.phase) == "hibernating"
  let state = organism.absorb(state, organism.Recover(10))
  assert state.energy == 10
  assert organism.phase_name(state.phase) == "awake"
}

pub fn checkpoint_hydration_round_trips_all_phases_test() {
  let original = eldritch_native.birth("eldritch-checkpoint")
  let awake = eldritch_native.apply_event(original, "heartbeat", 3)
  let sleeping = eldritch_native.apply_event(awake, "shutdown", 0)
  let alarmed = eldritch_native.apply_event(awake, "alarm", 90)
  let all_states = [original, awake, sleeping, alarmed]
  list.each(all_states, fn(state) {
    let assert Ok(restored) = eldritch_native.hydrate_checkpoint(
      state.identity,
      state.generation,
      state.heartbeats,
      state.energy,
      state.discoveries,
      state.alarms,
      eldritch_native.checkpoint_phase(state),
    )
    assert restored == state
    let next = eldritch_native.apply_event(restored, "recover", 10)
    let compared = eldritch_native.apply_event(state, "recover", 10)
    assert next == compared
  })
}

pub fn malformed_typed_checkpoints_fail_closed_test() {
  assert eldritch_native.hydrate_checkpoint("eldritch", 1, 0, 100, 0, 0, "awake") == Error(Nil)
  assert eldritch_native.hydrate_checkpoint("eldritch", 0, 0, 101, 0, 0, "awake") == Error(Nil)
  assert eldritch_native.hydrate_checkpoint("eldritch", 0, 0, 100, 0, 0, "unknown") == Error(Nil)
  assert eldritch_native.hydrate_checkpoint("", 0, 0, 100, 0, 0, "awake") == Error(Nil)
}
