# Design Document: Consultant Example

## Overview

`examples/consultant` is a second, independent example on the Bookbone services model: "Atlas Strategy Studio", a fictional strategy-consulting studio in `America/Los_Angeles`. It mirrors the shape of `examples/barbershop` file for file but shares no code with it and makes no change to `packages/core` or `packages/mcp`. Both examples prove the engine is business-agnostic.

## Architecture

```
examples/consultant/
  package.json            @bookbone/example-consultant, depends only on @bookbone/core
  tsconfig.json            extends ../../tsconfig.base.json
  src/
    bookbone.config.ts     engineConfig + re-exports catalogPresentation, branding
    presentation.ts        display-only names/prices/branding (not read by the engine)
    clocks.ts               FixedClock (Demo_Instant) + SystemClock, copied minimal (ADR 0011 pattern)
    capturing-email.ts      CapturingEmail wrapper + extractConfirmationCode, copied minimal
    runtime.ts              createLocalRuntime(): wires MemoryStorageAdapter + ConsoleEmailAdapter + createEngine
    seed.ts                 seedAppointments + seedDemo(engine, ownerCredential)
    demo-flow.ts            runDemoFlow(runtime): the scripted customer journey, returns a report
    demo.ts                 CLI entry: Node version check, runs the flow, prints the report
  test/
    config.test.ts
    seed.test.ts
    demo-flow.test.ts
    runtime.test.ts
    architecture.test.ts
  README.md
```

Each module plays the same role as its barbershop counterpart (see `examples/barbershop/src/*`), re-implemented from scratch with consultant data. `clocks.ts` and `capturing-email.ts` are small (under 40 lines each) and contain no booking logic, so duplicating them is cheaper than adding a shared package, which the architecture test forbids anyway (`examples must not import from each other`).

## Components and Interfaces

**Config_Module** (`bookbone.config.ts`): plain `EngineConfig` object. Business zone `America/Los_Angeles`. Services: `intro-call` (30 min, buffer 0, staff `priya`+`tom`), `strategy-session` (60 min, buffer 15, staff `priya`), `workshop` (90 min, buffer 15, staff `tom`). Staff `priya` and `tom` each have Monday–Friday working hours with a lunch gap (e.g. 09:00–12:00 and 13:00–17:00). One holiday `2026-12-25`. `tom` has time off `2026-12-14`–`2026-12-15`. `minimumLeadTimeMinutes: 240`, `holdDurationMinutes: 20`, `cancellationDeadlineMinutes: 1440`, `maxConfirmationAttempts` and `idempotencyKeyRetentionMinutes` copied at barbershop's defaults.

**Presentation/Branding** (`presentation.ts`): `catalogPresentation` (display names, short descriptions, prices in USD) and `branding` (name "Atlas Strategy Studio", tagline, a blue/teal palette distinct from the barbershop's, a placeholder `logoPath`). Never passed into `engineConfig`.

**Clock** (`clocks.ts`): same `FixedClock`/`SystemClock` shape as the barbershop, with `DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z'` (the Demo_Instant). This is the same instant `packages/mcp`'s `runtime.ts` defaults to, so the seed is valid both when run locally (example's own `FixedClock`) and when served over MCP (the MCP server's default clock) — no change to `packages/mcp` is needed. In Los Angeles this instant is Monday 2026-12-07T01:00 PST, before working hours; all seed and demo bookings land on later weekdays, satisfying the 240-minute lead time.

**CapturingEmail** (`capturing-email.ts`): wraps an `EmailPort`, records sent messages, exposes `extractConfirmationCode`, identical in shape to the barbershop's.

**Runtime** (`runtime.ts`): `createLocalRuntime(options)` wires `MemoryStorageAdapter`, `ConsoleEmailAdapter` (wrapped by `CapturingEmail`), `FixedClock` by default (`BOOKBONE_DEMO_CLOCK=system` opts into `SystemClock`), and `createEngine`. Owner credential from `BOOKBONE_OWNER_API_KEY` or a random value, as in the barbershop.

**Seed_Module** (`seed.ts`): `seedAppointments` is a fixed list of 5–6 confirmed appointments across both staff and all three services, each dated on a weekday at least 240 minutes after the Demo_Instant, inside working hours, outside the lunch gap, the holiday and `tom`'s time off. `seedDemo(engine, ownerCredential)` books each through `engine.bookDirect`, stopping at the first rejection and returning the engine error with `idempotencyKey` and `engineCode` in `details`, exactly like the barbershop's seed.

**Demo_Flow** (`demo-flow.ts`): `runDemoFlow(runtime)` returns a `DemoReport` of `DemoStepResult[]`. Steps: (1) load config and seed, (2) list availability for `intro-call`, (3) hold+confirm an Intro call with the emailed code, (4) reschedule it, (5) cancel it and show the slot is offered again, (6) hold+confirm a Strategy session with `priya`, (7) attempt a second hold on the same consultant and time and show it is rejected with `SLOT_UNAVAILABLE`. Pure function of the runtime; prints nothing.

**CLI** (`demo.ts`): checks the Node major version against `.nvmrc`, calls `createLocalRuntime({ quietEmail: true })`, runs the flow, prints steps and captured emails to stdout, exit code 0/1 on `report.allOk`.

## Data Models

Reuses `@bookbone/core` types (`EngineConfig`, `ServiceId`, `StaffMemberId`, `Customer`, `BookDirectResult`, `Slot`, `BookingError`, `Result`) without modification. No new types are introduced beyond the presentation/branding interfaces, which copy the barbershop's shapes.

## Error Handling

Every engine call is checked against `Result.ok` before use; failures propagate as a failed `DemoStepResult` or a returned `BookingError` from `seedDemo`, matching the barbershop's pattern. No new error types.

## MCP Wiring

No code change in `packages/mcp`. `packages/mcp/bin/server.ts --config examples/consultant/src/bookbone.config.ts --seed examples/consultant/src/seed.ts` loads `engineConfig`/`catalogPresentation` via `loadConfigModule` and `seedDemo` via `loadSeedModule`, both path-based and business-agnostic already. The MCP server's own default fixed clock is `2026-12-07T09:00:00.000Z` (`packages/mcp/src/runtime.ts`), identical to the Demo_Instant, so the seed validates under both runtimes without any extra configuration.

## Testing Strategy

This example is static configuration, a fixed seed list and a fixed scripted demo — there is no meaningful randomized input space (the engine's own invariants: no double booking, idempotency, hold/confirm/cancel, DST are already covered by property-based tests in `packages/core` per `booking-invariants.md`, and must not be re-verified here). Per the PBT applicability rules, this design has **no Correctness Properties section**; testing uses unit and integration tests only:

- `config.test.ts`: `engine.loadConfig(engineConfig)` returns `ok`; distinct eligible staff per service; configured lead time/hold/cancellation values; fictional `@example.com` emails only; no secret-like strings.
- `seed.test.ts`: `seedDemo` books every appointment and returns one result per entry; every seed appointment's local start is a weekday, outside the lunch gap, the holiday and `tom`'s time off, and at least 240 minutes after the Demo_Instant; running `seedDemo` twice leaves one booking per idempotency key; a crafted invalid appointment is rejected with the idempotency key in `details`.
- `demo-flow.test.ts`: the flow completes all steps `ok` at the Demo_Instant; the second Strategy-session hold is rejected with `SLOT_UNAVAILABLE`; running the flow twice on fresh runtimes produces deep-equal reports (determinism); a forced failure (invalid confirmation code) stops the flow and marks that step failed.
- `runtime.test.ts`: `createLocalRuntime` wires a working engine with no network access.
- `architecture.test.ts`: mirrors the barbershop's import allow-list, forbidden-import, and package/root-wiring checks, extended to also forbid importing from `examples/barbershop`.
