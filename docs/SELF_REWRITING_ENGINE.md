# Code-native self-rewriting engine

The intelligence core now supports composable source transformations and
multi-generation candidate evolution:

- `host/intelligence-rewriter.mjs`: exact-region replacement, exported
  function/constant append, and comment insertion with per-edit hashes.
- `host/intelligence-evolution.mjs`: iterate transformation strategies,
  retain the generation lineage, and return final candidate source.
- `host/intelligence-evolution.test.mjs`: regression tests for reproducible
  rewriting, lineage integrity, and rejection of unsupported operations.

Run from `cores/gleam`:

```sh
node --test host/intelligence-evolution.test.mjs
node --test host/intelligence*.test.mjs
```

The code generates revised source in memory. It does not automatically
overwrite checked-out files, change running modules, or bypass coordinator
interlocks. Generated code requires independent evaluation before adoption.
