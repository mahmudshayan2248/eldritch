# Verified self-rewriting selection

`host/intelligence-evolution-selector.mjs` connects the source rewriter to
an independent semantic verifier. It evaluates candidate revisions against
the original source, records rejection reasons, and returns the first
behavior-preserving candidate as a proposal.

The initial verifier recognizes only exact decision comparator transformations
and leading comment changes. It deliberately rejects unknown generated
programs rather than treating test success as proof of equivalence.

Run:
```sh
cd cores/gleam
node --test host/intelligence-evolution-selector.test.mjs
node --test host/intelligence*.test.mjs
```

The selection result includes candidate hashes and reviewable source but
never writes to the working tree or activates a rewritten module. Extending
the verifier to additional code families requires independent behavioral
oracles and actual runtime tests.
