import eldritch_native/clock

pub fn coalesces_missed_intervals_test() {
  let clock = clock.create("heartbeat", 1_000, 5_000)
  assert clock.due(clock, 1_000)
  let clock = clock.advance(clock, 34_000)
  assert clock.next_due_ms == 36_000
  assert !clock.due(clock, 34_000)
  assert clock.due(clock, 36_000)
}

pub fn never_runs_paused_schedule_test() {
  let schedule = clock.create("watch", 0, 1_000)
  let schedule = clock.pause(schedule)
  assert !clock.due(schedule, 50_000)
  let schedule = clock.resume(schedule)
  assert clock.due(schedule, 50_000)
}

pub fn minimum_interval_is_enforced_test() {
  let schedule = clock.create("safe", 0, 1)
  assert schedule.interval_ms == 1_000
}
