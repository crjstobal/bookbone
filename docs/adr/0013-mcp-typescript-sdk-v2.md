# 0013: MCP TypeScript SDK v2 (@modelcontextprotocol/server)

Status: Accepted

## Context

`packages/mcp` needs to speak the Model Context Protocol over stdio (ADR 0008: MCP is primary).
Two npm scopes currently claim the "official TypeScript MCP SDK" name: the v1 line
(`@modelcontextprotocol/sdk`, latest `1.32.2`) and the v2 line, split into
`@modelcontextprotocol/server` and `@modelcontextprotocol/client` (latest `2.4.0` each, published
2026-10-23). v2 implements the current (2026-07-28) MCP spec and is the project's documented stable
release line; v1 is the superseded, single-package shape with deep import paths.

`packages/mcp` is a server only — it never acts as an MCP client — so it needs exactly one of the
two v2 packages, not the single all-in-one v1 package.

tech.md requires strict TypeScript and pinned exact versions; structure.md requires the Tool_Registry
of `packages/mcp` to import no MCP SDK, so the SDK choice must not leak into the shared schema module
that a future WebMCP adapter will also use.

## Decision

- Depend on `@modelcontextprotocol/server` pinned to `2.4.0` (exact) as the sole MCP SDK dependency
  of `packages/mcp`. Do not depend on `@modelcontextprotocol/sdk` (v1, superseded) or on
  `@modelcontextprotocol/client` (this package never acts as a client in production; an in-process
  test pairs it with the client package as a devDependency only).
- `@modelcontextprotocol/server`'s `engines.node` is `>=20`, compatible with this repository's pinned
  Node 22 (`.nvmrc` = `22`).
- Use the server's `fromJsonSchema<T>(schema)` helper to register tools from the plain JSON Schema
  documents the Tool_Registry already defines, rather than writing tool schemas in Zod. This avoids
  adding Zod (a regular, not peer, dependency of `@modelcontextprotocol/server`) to `packages/mcp`'s
  own `package.json`, and keeps the Tool_Registry importable with no MCP SDK and no schema library
  on its own import graph.
- Use `serveStdio` from the `@modelcontextprotocol/server/stdio` subpath to run the server; this is
  the SDK's documented one-call stdio entry point and keeps Node-only code (the subpath) out of the
  package's root entry point.
- Rely on the SDK's bundled AJV validator (the Node default for `fromJsonSchema`) rather than adding
  a second JSON Schema validator dependency.

## Consequences

- Two new pinned dependencies recorded in `packages/mcp/package.json` and `package-lock.json`:
  `@modelcontextprotocol/server@2.4.0` (dependency) and `@modelcontextprotocol/client@2.4.0`
  (devDependency, for the in-process test transport only).
- `zod@^4.2.0` and `ajv@^8.17.1` arrive transitively through `@modelcontextprotocol/server` but are
  never imported directly by any module in `packages/mcp`.
- If the project later needs a WebMCP adapter (ADR 0008) or an HTTP transport, it reuses the same
  Tool_Registry; only a new thin binding module needs a new SDK-specific dependency, following this
  same pattern.
- Revisit if `@modelcontextprotocol/server` ships a 3.x line with a breaking change to
  `registerTool`, `fromJsonSchema`, or `serveStdio`.
