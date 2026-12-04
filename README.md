# Bookbone

An open-source booking skeleton for one small business (a barbershop, a studio, a restaurant, a consultant), built so AI agents can book too. Someone tells their assistant "book me a haircut Tuesday at 10", and the assistant books it through an MCP server.

Agents book safely because an agent can only create a **hold**. A hold blocks the slot, but only the customer's emailed confirmation code (or the owner's API key) turns it into a confirmed booking ([ADR 0004](docs/adr/0004-hold-then-confirm.md)). The engine never double books, handles DST, and answers a repeated request with the same result, and each of those rules has property-based tests.

The repo ships three examples on the same skeleton and the same engine. Each has its own config, seed data, branding and demo, and they share no code.

- **Barbería Sombra**, a barbershop in `Europe/Madrid` ([examples/barbershop](examples/barbershop/README.md)): the services model, with staff.
- **Atlas Strategy Studio**, a consultant in `America/Los_Angeles` ([examples/consultant](examples/consultant/README.md)): the services model, with staff.
- **Nori Dining**, a restaurant in `Asia/Tokyo` ([examples/restaurant](examples/restaurant/README.md)): tables expressed as resources of the engine, with party-size services that pick eligible tables. It does not support per-booking notes, deposits or table combining.

The classes model (spots, waitlist) is not built.

> Status: v0.1.0, early. The booking engine, the MCP server and the barbershop, consultant and restaurant examples work. The API, web page, DynamoDB adapter and the classes example are not built yet (see [What is not built yet](#what-is-not-built-yet)). See [CHANGELOG.md](CHANGELOG.md).

## Quick start (no accounts, no keys)

Requires Node 22 and npm 10.

```bash
npm ci                     # install the pinned dependencies
npm test                   # run all tests once
npm run dev                # barbershop demo: hold, confirm, reschedule, cancel, double-booking rejected
npm run demo:consultant    # consultant demo (Atlas Strategy Studio), same flow
npm run demo:restaurant    # restaurant demo (Nori Dining), tables as resources
```

To let an AI agent book, start the MCP server over stdio:

```bash
npm run mcp:barbershop
npm run mcp:consultant
npm run mcp:restaurant
```

To connect one to Kiro, copy the `mcp.json` example from [packages/mcp/README.md](packages/mcp/README.md#connect-kiro). The demo emails (with the confirmation code) are printed on the server's standard error, so you play the customer. More in the [barbershop README](examples/barbershop/README.md) and the [consultant README](examples/consultant/README.md) and the [restaurant README](examples/restaurant/README.md).

To watch an agent book in a browser, `ANTHROPIC_API_KEY=... npm run web:barbershop` opens a chat with a Claude agent that books through the MCP server, next to a live board of the day (`BOOKBONE_EXAMPLE=restaurant` for the restaurant). This demo page was built with Claude Code; see [examples/barbershop-web](examples/barbershop-web/README.md).

## The five booking invariants

These never break. The rules are in [.kiro/steering/booking-invariants.md](.kiro/steering/booking-invariants.md). All paths are relative to the repository root.

| #   | Invariant                                 | Enforced in                                                                                                                                    | Property tests (fast-check)                                                                                                                                                                                                 |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | No double booking                         | Atomic `claim` in `packages/core/src/adapters/memory-storage.ts` (storage port), used by `packages/core/src/domain/holds.ts` and `bookings.ts` | `packages/core/src/adapters/memory-storage.property.test.ts`, `packages/core/src/domain/availability.test.ts`. Concurrent claims through MCP: `packages/mcp/test/concurrency.test.ts` (example-based).                      |
| 2   | Time zones and DST                        | `packages/core/src/time/index.ts`                                                                                                              | `packages/core/src/time/index.test.ts`, `packages/core/src/time/dst-boundaries.test.ts`, `packages/core/src/domain/availability.test.ts`. MCP level: `packages/mcp/test/dst.test.ts` (example-based).                       |
| 3   | No confirmation without the customer      | `packages/core/src/domain/holds.ts` and `secrets.ts` (code check, expiry, attempt limit, authorize before reporting state)                     | `packages/core/src/domain/holds.test.ts`, `packages/core/src/domain/authorization.test.ts`, `packages/core/src/domain/secrets.test.ts`. No secret leaks through tools: `packages/mcp/test/secret-leakage.property.test.ts`. |
| 4   | Idempotency                               | `packages/core/src/domain/idempotency.ts`                                                                                                      | `packages/core/src/domain/idempotency.test.ts`. MCP level: `packages/mcp/test/idempotency.test.ts` (example-based).                                                                                                         |
| 5   | Cancel frees capacity (waitlist promotes) | `cancelBooking` and `cancelHold` in `packages/core/src/domain/bookings.ts` and `holds.ts`                                                      | `packages/core/src/domain/bookings.test.ts` covers the freed slot. The waitlist half is **not built**: waitlists belong to the classes model, which does not exist yet.                                                     |

## How it was built with Kiro

The project was developed spec-first. Each spec in `.kiro/specs/<name>/` has `requirements.md`, `design.md` and `tasks.md`.

- [`booking-engine-core`](.kiro/specs/booking-engine-core/): the engine in `packages/core` for the services model (availability, buffers, multi-service bookings, holds, confirmation codes, cancel, reschedule, idempotency, DST).
- [`barbershop-example`](.kiro/specs/barbershop-example/): the barbershop config, seed data, branding and a runnable demo, with no engine logic.
- [`mcp-server`](.kiro/specs/mcp-server/): the stdio MCP server in `packages/mcp` with six customer tools and four owner tools.
- [`consultant-example`](.kiro/specs/consultant-example/): the Atlas Strategy Studio config, seed data, branding and demo, a second services-model application with no engine logic.
- [`restaurant-example`](.kiro/specs/restaurant-example/): the Nori Dining config, seed data, branding and demo, with tables expressed as resources and no engine logic.

Kiro also reads project rules from the repo:

- **Steering** in [`.kiro/steering/`](.kiro/steering/): `product`, `tech`, `structure`, `security`, `booking-invariants`, `testing`, `mcp-tools`, `integrations`, `adapting`.
- **Hooks** in [`.kiro/hooks/`](.kiro/hooks/): run core tests on save, remind to update the changelog after a task, validate `bookbone.config.ts` on save.
- **ADRs** in [`docs/adr/`](docs/adr/): 13 short decision records (single tenant, hold then confirm, UTC plus IANA zones, idempotency keys, and more).

Spec review also found a conflict between the spec and the security rules. The engine now checks the credential before it reports whether an id exists or what state it is in, and the spec text says so.

## Repository layout

```
packages/
  core/                 booking engine, domain types, ports, in-memory storage, console email
  mcp/                  stdio MCP server (@bookbone/mcp)
examples/
  barbershop/           services model: Barbería Sombra (Europe/Madrid), config, seed data, branding, demo
  consultant/           services model: Atlas Strategy Studio (America/Los_Angeles), config, seed data, branding, demo
  restaurant/           tables as resources: Nori Dining (Asia/Tokyo), config, seed data, branding, demo
docs/adr/               architecture decision records
.kiro/                  specs, steering, hooks
.github/workflows/      CI: npm ci, lint, typecheck, tests
```

`packages/core` depends only on ports (storage, clock, email). Adapters live outside it, and ESLint rules keep adapter and network imports and `Date.now()` calls out of core.

Other commands: `npm run lint`, `npm run typecheck`, `npm run format:check`.

## What is not built yet

- `packages/api` (HTTP API), `packages/web` (booking page, widget, owner dashboard), `packages/storage-dynamodb` and `infra/` (AWS CDK). Today there is only the in-memory storage, so nothing runs on AWS.
- The **classes** model (weekly schedule, spots, waitlist, passes). `examples/pole-studio` does not exist.
- Table notes (such as allergies), deposits and table combining. The restaurant example models tables as resources only, and the engine stores just the customer's name and email.
- Add-ons: SES email, Stripe deposits, Google Calendar. Email is console or standard error only.
- WebMCP, SMS and OAuth login. The last two are deferred to v2.
- The MCP server has no tool to look up a booking by id.

## One deployment, one business

Bookbone is single-tenant by design. Deploy once per client ([ADR 0001](docs/adr/0001-single-tenant-deployment.md)).

## License

[MIT](LICENSE)
