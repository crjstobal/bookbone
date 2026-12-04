# @bookbone/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI agent book appointments with the Bookbone engine. It talks over stdio, so any MCP client (Kiro, Claude Desktop, and others) can start it as a child process.

The server holds no booking logic. Every rule (overlap, lead time, hold expiry, idempotency, DST, authorization) comes from `@bookbone/core`. This package validates input, calls the engine, and turns engine errors into messages an agent can act on.

It runs with no AWS account and no keys: in-memory storage, a fake clock, and demo emails written to standard error.

## Start the barbershop demo

```bash
npm install
npm run mcp:barbershop
```

This runs `tsx packages/mcp/bin/server.ts --config examples/barbershop/src/bookbone.config.ts --seed examples/barbershop/src/seed.ts`. The server loads the config, seeds six demo appointments, and waits for JSON-RPC on stdin. Nothing else is printed on standard output, because that stream belongs to the protocol. Logs and demo emails go to standard error.

Flags:

- `--config <path>` (required): a module that exports `engineConfig` (and optionally `catalogPresentation`).
- `--seed <path>` (optional): a module that exports `seedDemo`.

If the config or seed cannot be loaded, the server writes the cause to standard error and exits with a non-zero code before it registers any tool.

## Connect Kiro

Add this to `.kiro/settings/mcp.json` in the repository root (the paths are relative to the repository root):

```json
{
  "mcpServers": {
    "bookbone-barbershop": {
      "command": "npx",
      "args": [
        "tsx",
        "packages/mcp/bin/server.ts",
        "--config",
        "examples/barbershop/src/bookbone.config.ts",
        "--seed",
        "examples/barbershop/src/seed.ts"
      ],
      "env": {
        "BOOKBONE_MCP_OUTBOX_FILE": ".bookbone-outbox.log"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

This starts the six customer tools only. The demo emails, including the confirmation code, are also appended to `.bookbone-outbox.log` in the repository root, which `.gitignore` already covers (`*.log`). The file is created on first write; the server does not create missing directories, so keep the path in an existing directory. To enable the four owner tools, add `"BOOKBONE_OWNER_API_KEY": "<your own key>"` to `env`. Never commit a real key.

## Tools

### Public tools (always available)

| Tool                 | What it does                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_services`      | Lists services (duration, buffer, eligible staff, display name and, when the business shows one, price) and staff, plus the business time zone. |
| `get_availability`   | Finds free slots for one to ten services between two local dates (at most 31 days). Takes an optional `limit`.                                  |
| `create_booking`     | Reserves a slot as a **hold**. It does not confirm anything.                                                                                    |
| `confirm_booking`    | Confirms a hold with the confirmation code the customer received by email.                                                                      |
| `cancel_booking`     | Cancels a hold (with the confirmation code) or a booking (with the management token).                                                           |
| `reschedule_booking` | Moves a confirmed booking to a new start time, using the management token.                                                                      |

### Owner tools (only when `BOOKBONE_OWNER_API_KEY` is set)

| Tool                    | What it does                                                      |
| ----------------------- | ----------------------------------------------------------------- |
| `book_as_owner`         | Books a confirmed appointment directly, with no hold and no code. |
| `confirm_hold_as_owner` | Confirms an existing hold without the customer code.              |
| `cancel_as_owner`       | Cancels a hold or booking by identifier.                          |
| `reschedule_as_owner`   | Moves a confirmed booking without the management token.           |

Every owner tool takes an `ownerKey` argument. With no key configured, these four tools are not registered at all and the server logs `Owner_Tools disabled: no owner key configured` on standard error.

### Rules that apply to every tool

- **Strict input.** Unknown fields are rejected with `INVALID_INPUT`, and the error names each bad field.
- **Idempotency.** Every mutating tool requires an `idempotencyKey` (1 to 128 characters). The server never makes one up. The agent picks one key per intended action and reuses it on a retry. The same key with the same input returns the same result and creates one booking. The same key with different input returns `IDEMPOTENCY_KEY_CONFLICT`. See [ADR 0006](../../docs/adr/0006-idempotency-keys.md).
- **Times.** Results give UTC instants plus `businessTimeZone`. A start time with an offset (`2026-12-09T10:00:00+01:00`) is exact. A start time without an offset is read as local time in the business time zone. On a clock-change night the server returns `LOCAL_TIME_AMBIGUOUS` (with both offsets) or `LOCAL_TIME_NONEXISTENT` instead of guessing.
- **Errors.** A business error comes back as a normal tool result with `isError: true` and a body of `{ code, message, details?, nextStep, alternatives? }`. `nextStep` tells the agent what to say or do next. A taken slot on `create_booking` or `book_as_owner` returns `SLOT_UNAVAILABLE` with up to five nearby `alternatives`. Stack traces are never returned.
- **Secrets.** No result or error repeats a confirmation code, management token or owner key that you passed in.

## The agent never sees the confirmation code

`create_booking` only creates a hold ([ADR 0004](../../docs/adr/0004-hold-then-confirm.md)). The customer confirms with a code that is sent to their email, and the agent has no way to read it. The agent must ask the customer for the code.

In this demo there is no real email. The server prints each email on **standard error** in this form:

```text
[bookbone-demo-email] to=dana@example.com subject=Your confirmation code
Your confirmation code is 5HCVBEEV. Use it before 2026-12-07T09:15:00Z to confirm your appointment.
```

Where to find it:

- **Kiro:** open the MCP server logs for `bookbone-barbershop` (the MCP Servers view in the Kiro panel). Standard error from the server appears there.
- **Other clients:** most clients show a server's standard error in their MCP log view. If yours does not, set `BOOKBONE_MCP_OUTBOX_FILE` and read the file.
- **Terminal:** if you run `npm run mcp:barbershop` yourself, the email appears in that terminal.

You play the customer: copy the code from the log and give it to the agent when it asks.

## Environment variables

None is required. The server starts with an empty environment.

| Variable                   | Effect                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOKBONE_OWNER_API_KEY`   | Enables the four owner tools and sets the key they check. A blank value counts as unset.                                                                                           |
| `BOOKBONE_DEMO_CLOCK`      | Set to `system` to use the real clock. Any other value, or unset, uses the fixed clock.                                                                                            |
| `BOOKBONE_MCP_OUTBOX_FILE` | A file path. Every demo email is also appended to it. **The file stores each email in plain text, including the confirmation code.** Use it only for demos and keep it out of git. |

### Fixed clock and December 2026 seed

By default the server's clock is fixed at **2026-12-07T09:00:00Z**, so the demo behaves the same on every run. The six seed appointments are on 2026-12-09, 2026-12-10 and 2026-12-11, and 2026-12-08 is a holiday. Dates before the fixed clock are in the past, so ask for dates after it. If you set `BOOKBONE_DEMO_CLOCK=system`, the date is today's, and the December 2026 seed may be in the past or far ahead. Ask the agent for slots on or after 2026-12-09 in the default mode.

Holds last 15 minutes of clock time. With the fixed clock, time does not pass between calls, so a hold does not expire while you read the log.

## Risk: the owner key passes through the agent

An owner tool takes `ownerKey` as a normal tool argument. The agent must put the key into the call, so the key goes through the agent's context. The model provider and the MCP client's logs can see it.

Use the owner tools only with an agent and a client you trust. Do not paste the owner key into a chat with a customer, and do not give an untrusted agent a server that has the key configured. Customers' agents should connect to a server started without `BOOKBONE_OWNER_API_KEY`, where the owner tools do not exist.

## Example conversation

The output below is copied from a real run of `npm run mcp:barbershop`.

**Customer:** Book me a men's cut on December 9th. I'm Dana, dana@example.com.

**Agent** calls `get_availability`:

```json
{
  "serviceSequence": ["mens-cut"],
  "startDate": "2026-12-09",
  "endDate": "2026-12-09",
  "limit": 3
}
```

Result (first slot shown): `start: "2026-12-09T08:30:00Z"`, `staffAssignments: ["marco"]`, `businessTimeZone: "Europe/Madrid"`, `total: 87`, `truncated: true`.

**Agent:** Marco has 09:30 local time on 9 December. Do you want it?

**Customer:** Yes.

**Agent** calls `create_booking` with a fresh key:

```json
{
  "serviceSequence": ["mens-cut"],
  "start": "2026-12-09T08:30:00Z",
  "staffAssignments": ["marco"],
  "customer": { "name": "Dana Demo", "email": "dana@example.com" },
  "idempotencyKey": "book-001"
}
```

Result:

```json
{
  "holdId": "99f84ebec6701b56b10af2edad121eda",
  "status": "held",
  "expiresAt": "2026-12-07T09:15:00Z",
  "businessTimeZone": "Europe/Madrid",
  "nextStep": "This is a hold, not a confirmed booking. Tell the Customer to check their email for the confirmation code, ask them for it, and call confirm_booking before the hold expires. Never guess the code."
}
```

**Agent:** I've held the slot. Check your email for a confirmation code and send it to me.

**Customer** reads the code on the server's standard error (`5HCVBEEV`) and replies with it.

**Agent** calls `confirm_booking`. If the customer mistypes the code, the result is:

```json
{
  "code": "UNAUTHORIZED",
  "message": "The credential is not valid.",
  "nextStep": "The credential was not accepted. Ask the Customer to re-read the code or token exactly as they received it and try again."
}
```

With the right code (a new `idempotencyKey` for this new action):

```json
{
  "bookingId": "dd0b905bb40339a1ce555acd396a394a",
  "status": "confirmed",
  "managementToken": "MVP2Ts8ArtRumJEbtvZKP4IQhigR5neKjjrtza3etSg",
  "nextStep": "Give the management token to the Customer now and tell them it is needed to cancel or reschedule and cannot be shown again."
}
```

**Agent:** You're booked for 09:30 on 9 December. Save this token, you need it to cancel or reschedule: `MVP2Ts8A…`.

If the agent repeats the same `confirm_booking` call (same key), it gets `managementTokenAlreadyIssued: true` and no token. To cancel later, the agent calls `cancel_booking` with `id`, `managementToken` and a new `idempotencyKey`, and gets `{ "id": "…", "status": "cancelled" }`. The slot is free again immediately.

There is no booking status tool in v1. The agent cannot look up a booking by id. It only knows what the tool results told it, so the customer should keep the management token.

## Related

- [ADR 0004: hold then confirm](../../docs/adr/0004-hold-then-confirm.md)
- [ADR 0006: idempotency keys](../../docs/adr/0006-idempotency-keys.md)
- [ADR 0008: MCP primary, WebMCP experimental](../../docs/adr/0008-mcp-primary-webmcp-experimental.md)
- [ADR 0013: MCP TypeScript SDK v2](../../docs/adr/0013-mcp-typescript-sdk-v2.md)
- [Booking invariants](../../.kiro/steering/booking-invariants.md)
