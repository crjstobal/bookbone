# 0006: Mutations are idempotent through keys

Status: Accepted (2026-11-29)

## Context

Agents retry requests after timeouts. A retry must not create a second booking, a second hold or a second charge.

## Decision

Every mutating operation (create hold, confirm, cancel, reschedule) accepts an idempotency key. The first request with a key stores its result. A repeated request with the same key and the same payload returns the stored result. The same key with a different payload is rejected. Keys expire after a retention period.

## Consequences

- The storage port needs an atomic "store if absent" operation for keys.
- If an agent sends no key, the server derives one only where that is safe. Otherwise it generates one and returns it.
- Property test: N retries with the same key produce exactly one booking.

## Clarification (packages/mcp)

The MCP tools (`packages/mcp`) always require `idempotencyKey` as an explicit argument on every
mutating tool and never take the "generates one and returns it" branch described above: an Agent
that forgets the key gets `INVALID_INPUT`, not a server-generated key. The reason is that an MCP
tool call is a single round trip with no session the server can tie a generated key to across a
retry; only the Agent knows when it is retrying the same intended action, so only the Agent can
supply a stable key across that retry.
