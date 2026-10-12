import eldritch_native/memory

pub fn fact_upserts_are_provenance_linked_test() {
  let facts = memory.empty(3)
  let facts = memory.remember(facts, "alpha", "first", "feed-1")
  let facts = memory.remember(facts, "alpha", "first", "feed-1")
  assert memory.size(facts) == 1
  let facts = memory.remember(facts, "alpha", "revised", "feed-2")
  assert memory.size(facts) == 1
  let assert Ok(fact) = memory.recall(facts, "alpha")
  assert fact.revision == 2
  assert fact.source == "feed-2"
}

pub fn capacity_blocks_unbounded_growth_test() {
  let memory = memory.empty(1)
  let memory = memory.remember(memory, "first", "1", "trusted")
  let memory = memory.remember(memory, "second", "2", "trusted")
  assert memory.size(memory) == 1
  assert memory.recall(memory, "second") == Error(Nil)
}

pub fn facts_without_source_are_ignored_test() {
  let memory = memory.empty(100)
  let memory = memory.remember(memory, "a", "value", "")
  assert memory.size(memory) == 0
}
