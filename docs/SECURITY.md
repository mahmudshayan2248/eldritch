# Security boundaries — ELDRITCH Genesis

This is an experimental service that processes internet data. Run it
with least privilege and assume all external data is untrusted.

## Threat model

- Public feeds may contain adversarial strings, malformed XML, oversized
  responses, tracking links, or misleading information.
- Public servers may redirect to internal networks or return private IPs.
- Local HTTP access may be possible to other processes on the same PC.
- Users with filesystem access to the SQLite database can read its state.
- A remote Mac mini worker may disconnect in the middle of a task.

## Implemented protections

- Sources require explicit enrollment and are disabled by default.
- HTTPS is mandatory; custom ports, URL credentials, internal/reserved
  destination IPs, and HTTP redirects are disallowed.
- DNS answers are validated; the HTTPS connection is pinned to a
  validated address and the server certificate is checked against the
  original hostname.
- Fetch timeouts and response-byte caps are configurable.
- RSS and Atom parsers refuse XML DTDs; only a bounded number of feed
  entries are processed.
- Observations and rules are treated as data, not evaluated as Python.
- Jobs and rule actions are restricted to a small task allowlist.
- Experiments manipulate bounded numerical parameters, never shell
  commands or executable modules.
- SQLite transaction boundaries protect claims and schedule issuance.
- API binds to localhost; mutation requests require bearer auth. A
  non-loopback bind requires a token of at least 32 characters.
- Data directory, .env files, and SQLite databases are ignored by Git.

## Limitations

- The API uses plain HTTP by default. Remote access must go through a
  properly configured TLS-terminating proxy or secure tunnel.
- There is no multi-user authentication, roles, or secret vault yet.
- A bearer token alone is not a complete internet-facing security model.
- DNS and upstream server policies can change. Operators should use
  narrow, vetted feeds and monitor network access.
- Rule processing is intentionally simple; no untrusted plugin loader
  or arbitrary code-generation system is enabled.
- Database backups require access control and secure storage.
- Automated security scanning, dependency audits, and formal deployment
  policy are planned, not yet implemented.
- No claim is made that the system is safe to expose publicly.

## Emergency response

1. Stop the local process with Ctrl+C or service manager.
2. Disable scheduled automation and source polling by controlling the
   hosting environment and configuration.
3. Revoke any exposed API token; generate a replacement.
4. Preserve the database and relevant logs for debugging.
5. Restore a verified backup if database integrity is compromised.
6. Review the exact source and proposed action before restarting.

## Expansion policy

A self-modification or code-generation module must initially operate
inside an isolated test environment. Promoting code to a live runtime
requires reproducible tests, explicit owner approval, version control,
and rollback support. ELDRITCH must never propagate to computers
without the computer owner's informed authorization.
