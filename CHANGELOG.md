# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Repository scaffold: npm workspaces, TypeScript, Vitest, fast-check, ESLint, Prettier, all with exact pinned versions.
- MIT license.
- Kiro steering documents in `.kiro/steering/`.
- Kiro hooks in `.kiro/hooks/`.
- Architecture decision records in `docs/adr/`.
- GitHub Actions workflow running lint, typecheck and tests.
- Booking engine core in `packages/core`: services and staff catalog, availability, holds with confirmation codes, direct booking, cancellation, rescheduling, idempotency keys, and DST-safe time handling through `temporal-polyfill` (ADR 0011).
- Local adapters: in-memory storage and console email, plus a reusable Storage_Port contract suite.
- ESLint architecture rules that keep adapters, network imports and `Date.now()` out of `packages/core`.
- Barbershop example in `examples/barbershop`: engine config, presentation data, branding, seed appointments, a local runtime (fixed clock, capturing console email) and a demo that walks through hold, confirm, reschedule, cancel, multi-service booking and a rejected double booking.
- Root scripts `npm run dev` and `npm run demo:barbershop` to run the barbershop demo with no AWS account and no keys.
- `tsx` as a pinned development dependency to run the TypeScript demo (ADR 0012).

- MCP server in `packages/mcp` (`@bookbone/mcp`): a stdio server with ten tools. Six customer tools (`list_services`, `get_availability`, `create_booking`, `confirm_booking`, `cancel_booking`, `reschedule_booking`) and four owner tools (`book_as_owner`, `confirm_hold_as_owner`, `cancel_as_owner`, `reschedule_as_owner`) that need the owner API key. See `packages/mcp/README.md`.
- Root script `npm run mcp:barbershop` to run the MCP server against the barbershop example with no AWS account and no keys.
- `@modelcontextprotocol/server` and `@modelcontextprotocol/client` as pinned dependencies of `packages/mcp` (ADR 0013).
- Consultant example in `examples/consultant` (`@bookbone/example-consultant`): Atlas Strategy Studio, a second application on the same engine in the `America/Los_Angeles` time zone. It has its own config, presentation data, branding, seed appointments, local runtime and a demo. It shares no code with the barbershop example and changes neither `packages/core` nor `packages/mcp`.
- Root scripts `npm run demo:consultant` and `npm run mcp:consultant` to run the consultant demo and the MCP server against it with no AWS account and no keys.
- Restaurant example in `examples/restaurant` (`@bookbone/example-restaurant`): Nori Dining, a third application on the same engine in the `Asia/Tokyo` time zone. Tables are expressed as resources (eight tables, with party-size services that pick eligible tables), with its own config, presentation data, branding, seed bookings, local runtime and demo. It shares no code with the other examples and changes neither `packages/core` nor `packages/mcp`. Limits: no per-booking notes, no deposit, no table combining.
- Root scripts `npm run demo:restaurant` and `npm run mcp:restaurant` to run the restaurant demo and the MCP server against it with no AWS account and no keys.

### Fixed

- `list_services` and the MCP presentation type treat `displayPrice` as optional, so a business without prices (the restaurant example) lists and books cleanly.
- Core: `confirmHold`, `cancelHold`, `cancelBooking` and `reschedule` now check the credential before the id or status. Callers without a valid Owner_Credential get the same `UNAUTHORIZED` for unknown ids and for confirmed, cancelled or spent holds and bookings, so neither the id nor its status is revealed. An expired hold is only reported to the holder of the correct code. The owner credential still gets the specific not-found or wrong-state error. Failed attempts are still counted only for real, active holds.

### Changed

- npm workspaces now include `examples/*`.
- ADR 0006 clarified: MCP tools require `idempotencyKey` as an explicit argument on every mutating call. A missing key returns `INVALID_INPUT` instead of a server-generated key.
- Barbershop demo output (`npm run dev`): emails for the seed appointments are no longer printed (step 1 shows only their count), and each step prints the emails it sent indented under its result, instead of all emails before the report.
- MCP: `reschedule_booking` and `reschedule_as_owner` now return `end` as start plus the service durations, without buffers, matching `get_availability` and `book_as_owner`. Before, it included the service buffer.
