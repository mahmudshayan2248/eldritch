/// Explainable, source-attributed, capacity-bounded fact memory.
import gleam/list

pub type Fact {
  Fact(key: String, value: String, source: String, revision: Int)
}

pub type Memory {
  Memory(facts: List(Fact), capacity: Int)
}

pub fn empty(capacity: Int) -> Memory {
  Memory(facts: [], capacity: capacity)
}

pub fn size(memory: Memory) -> Int {
  list.length(memory.facts)
}

pub fn recall(memory: Memory, key: String) -> Result(Fact, Nil) {
  list.find(memory.facts, fn(fact) { fact.key == key })
}

pub fn remember(memory: Memory, key: String, value: String, source: String) -> Memory {
  case key == "" || source == "" {
    True -> memory
    False -> {
      case recall(memory, key) {
        Ok(existing) -> {
          case existing.value == value && existing.source == source {
            True -> memory
            False -> {
              let facts = list.map(memory.facts, fn(fact) {
                case fact.key == key {
                  True -> Fact(
                    key: key, value: value, source: source,
                    revision: existing.revision + 1,
                  )
                  False -> fact
                }
              })
              Memory(..memory, facts: facts)
            }
          }
        }
        Error(_) -> {
          case size(memory) >= memory.capacity {
            True -> memory
            False -> Memory(
              ..memory,
              facts: [Fact(key: key, value: value, source: source, revision: 1), ..memory.facts],
            )
          }
        }
      }
    }
  }
}
