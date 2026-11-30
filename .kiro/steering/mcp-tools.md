---
inclusion: fileMatch
fileMatchPattern: 'packages/mcp/**'
---

# MCP tools

## Two tool sets

- **Public customer tools** (no key): list services, get availability, create booking, cancel booking.
- **Owner tools** (API key required): confirm, mark no-show, manage hours, and similar. Every owner tool checks the key before doing anything.

## Rules

- **Agents never confirm.** The public `create booking` tool creates a hold and returns instructions for the customer to confirm with the emailed code. No public tool turns a hold into a confirmed booking without that code.
- **Idempotency.** Mutating tools accept an idempotency key.
- **Schemas** are defined once in shared schema modules. The MCP server and the WebMCP adapter both use them, so the two never drift.
- **Naming:** snake_case verb-first names (`list_services`, `get_availability`, `create_booking`, `cancel_booking`). Descriptions say what the tool does, what it returns, and what the agent must tell the customer next.
- **Errors** are structured and actionable (for example "slot no longer available, here are the nearest alternatives"), never raw stack traces.
- **Times** in tool inputs and outputs are ISO 8601 with an offset, plus the business time zone name. Never use ambiguous local times.
- **API keys** come from the environment, are compared in constant time, and are never logged.
- **WebMCP** is experimental. Feature-detect it and do nothing when unsupported. MCP is the primary path.
