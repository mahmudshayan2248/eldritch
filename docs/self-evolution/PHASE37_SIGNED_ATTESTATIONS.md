# Phase 37 — Ed25519 signed execution lineage and one-time acceptance

Phase 36 proves that a portable execution lineage is internally consistent,
but its SHA-256 bundle root does not identify the party who created it.
Phase 37 introduces a **cryptographic issuer layer** around the existing
independently verified numeric DAG evidence.

## Implemented

1. Ed25519 signer generation and SHA-256 fingerprint of the DER SPKI public key.
   Private keys use PKCS#8 PEM format and are never placed in journal entries.
2. A domain-separated, detached signature over the exact typed execution
   claim. The claim includes repository, branch, audience, nonce, issue and
   expiry times, lineage root, node count and digest of output values.
3. Explicit external trust policy with pinned public key(s), repository,
   branch, audience and maximum lifetime. It refuses unknown, ambiguous,
   revoked, expired and future-dated signers.
4. A separate offline verifier that checks the Ed25519 signature **and** the
   full Phase 36 DAG/numeric lineage; a valid signature cannot rescue an
   invalid numeric result.
5. A durable one-time acceptance operation. Within the existing process
   lock, it verifies again, checks the hash-chained journal for an already
   consumed (key fingerprint, challenge) pair, and appends an acceptance
   receipt with a unique sequence and integrity hash.
6. Independent acceptance-ledger audit detects duplicate challenges and
   malformed records; no generated source is run during signature verification.
7. Negative tests for forged claims, untrusted keys, revocation, incorrect
   audience and branch, time expiry, wrong challenge, invalid numeric source,
   and duplicate acceptance.
8. GitHub Actions end-to-end demonstration using a **fresh ephemeral test key**
   on each runner. It signs Phase 35's *real five-task generated-code lineage*,
   verifies it using an explicitly pinned public key, consumes its nonce once,
   and confirms that tampering, revocation and a replay are all rejected.

## Commands

From \`cores/gleam\`:

\`\`\`sh
STORE=/path/to/eldritch-state
PREFIX=/secure/path/eldritch-signer

# Generate one Ed25519 private/public key pair (private file mode 0600).
node host/intelligence-development-cli.mjs attestation-keygen "$STORE" "$PREFIX"

# Explicitly pin the signer to this repository, branch and audience.
node host/intelligence-development-cli.mjs attestation-policy "$STORE" \
  "$PREFIX.public.pem" mahmudshayan2248/eldritch \
  assistant/native-intelligence-core > trusted-policy.json

# Subject JSON contains repository, branch, audience, nonce, issuedAtMs and ttlSeconds.
# Use a random unique nonce (at least 16 characters) chosen by the verifier.
node host/intelligence-development-cli.mjs attest-batch "$STORE" \
  MY_VERIFIED_BATCH "$PREFIX.private.pem" subject.json > signed.json

# Read-only verifier; the STORE argument is unused for the actual offline check.
node host/intelligence-development-cli.mjs verify-attestation "$STORE" \
  signed.json trusted-policy.json MY_EXPECTED_NONCE

# State-changing, one-time acceptance. This rejects a second use of the nonce.
node host/intelligence-development-cli.mjs accept-attestation "$STORE" \
  signed.json trusted-policy.json MY_EXPECTED_NONCE

node host/intelligence-development-cli.mjs audit-attestation-replay "$STORE"
\`\`\`

Never commit the private key, put it in the ELDRITCH experiment store, paste
its contents into chat, or emit its contents into CI logs. GitHub's ephemeral
CI key merely proves the implementation works; it **does not establish a
durable production issuer identity**. For production trust, securely provision
a persistent signing key and independently distribute/pin its public key.

## Trust boundaries and limits

- A signature proves only that the holder of the pinned private key signed
  the declared claim, which is internally verified for numeric consistency.
  It does **not** establish that Docker ran on a particular trusted machine.
- An attacker with the signing key can issue false origin statements.
  True machine attestation needs a separate hardware-backed or
  CI-provider-backed trust root.
- A policy shipped *inside* the signed bundle is **not** itself trustworthy.
  The verifier must supply the policy independently.
- The nonce should be issued by the verifier. Merely generating a nonce at
  the signer prevents accidental duplicates but not a deliberate replay.
- Read-only offline verification cannot remember prior nonces. The explicit
  \`accept-attestation\` operation provides local durable replay detection.
  A shared transactional database is still required for global multi-host
  single-use semantics.
- The append-only journal detects inconsistent edits relative to an
  externally trusted head; it is not an authenticated immutable ledger
  against someone able to replace all stored files.
- Signatures expire, and removing or revoking the key in policy rejects
  future verification. The retained signed JSON can still be inspected
  separately as historical evidence.

This phase **does not** add a language model, arbitrary generated-code
permissions, secrets access by autonomous code, or new network privileges.
