# 0014: Anthropic SDK and MCP client for the web demo

Status: Accepted

## Context

`examples/barbershop-web` is a local demo: a chat page where a Claude agent books through the
Bookbone MCP server, next to a live board of the day. It needs to call the Claude API and to talk to
the MCP server as a client. Neither is needed by `packages/core` or any other package.

## Decision

- Add `@anthropic-ai/sdk` (`1.17.0`) to call the Claude API, and `@modelcontextprotocol/client`
  (`2.4.0`) to connect to the MCP server (the client counterpart of the server SDK in ADR 0013).
- Both are dependencies of `examples/barbershop-web` only, pinned to exact versions. Core, the MCP
  package and the other examples do not depend on them.
- The Anthropic API key comes only from an environment variable (`ANTHROPIC_API_KEY`). It is never
  committed, logged or sent to the browser. Without it, the demo does not start the chat; the rest of
  the repository keeps working with no keys.
- The demo runs locally only. It is not part of the hosted demo or of any deployment.

## Consequences

- Two new pinned dependencies and their transitive packages, recorded in `package-lock.json`.
- Running the chat costs API usage on the developer's own key.
- Revisit if the demo moves into a deployed package, which would need rate limiting and a budget alarm.
