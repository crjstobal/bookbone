# Design Document: Restaurant Example

## Overview

`examples/restaurant` is a third, independent example: "Nori Dining", a fictional restaurant in `Asia/Tokyo`, demonstrating the "tables" booking model (`product.md`, model 3) by mapping it onto the same services-and-staff engine used by the barbershop and consultant examples. Each table is a `staff` entry with capacity 1; each party size is a `service` whose `eligibleStaff` lists the tables that fit that party. No change to `packages/core`, `packages/mcp`, `examples/barbershop` or `examples/consultant`. No third-party dependency beyond `@bookbone/core`.

**Mapping limitations (stated honestly, repeated in the README):** the engine stores only a customer's name and email, so this mapping has no per-booking notes (allergies, vegan requests, etc.), no deposit, no combining of adjacent tables for larger parties, and no seat-level capacity within a table — a table is either free or fully occupied for the slot, regardless of how many of its seats the party actually uses.

## Architecture

```
examples/restaurant/
  package.json            @bookbone/example-restaurant, depends only on @bookbone/core
  tsconfig.json           extends ../../tsconfig.base.json
  src/
    bookbone.config.ts    engineConfig + re-exports catalogPresentation, branding
    presentation.ts       display names, seat counts, party-size labels, branding (not read by the engine)
    clocks.ts             FixedClock (Demo_Instant) + SystemClock, copied minimal
    capturing-email.ts    CapturingEmail wrapper + extractConfirmationCode, copied minimal
    runtime.ts            createLocalRuntime(): MemoryStorageAdapter + ConsoleEmailAdapter + createEngine
    seed.ts                seedAppointments + seedDemo(engine, ownerCredential)
    demo-flow.ts           runDemoFlow(runtime): scripted journey, returns a report
    demo.ts                CLI entry
    branding/logo.svg
  test/
    config.test.ts
    seed.test.ts
    demo-flow.test.ts
    runtime.test.ts
    architecture.test.ts
  README.md
```

File roles mirror `examples/consultant/src/*` exactly; each file is re-implemented from scratch with restaurant data, no shared import between examples (enforced by `architecture.test.ts`).

## Components and Interfaces

**Config_Module** (`bookbone.config.ts`): `businessTimeZone: 'Asia/Tokyo'`. Eight Tables (capacity 1): `t1`–`t4` (2-tops), `t5`–`t6` (4-tops), `t7` (6-top), `t8` (8-top). Three Party_Services: `party-of-2` (90 min, buffer 15, eligible `t1`–`t6`), `party-of-4` (105 min, buffer 15, eligible `t5`, `t6`, `t7`), `party-of-6` (120 min, buffer 15, eligible `t7`, `t8`). Every Table's `workingHours` is the same two intervals, Tuesday–Sunday (`dayOfWeek` 2–6 and 0): `11:30`–`14:30` and `17:30`–`22:00`; no interval for Monday (`dayOfWeek` 1), so Monday is closed. One `holidays` entry. `minimumLeadTimeMinutes: 120`, `holdDurationMinutes: 15`, `cancellationDeadlineMinutes: 240`.

**Presentation/Branding** (`presentation.ts`): `catalogPresentation.staff[tableId]` gives a display name like `"Table 3 (window, seats 2)"` and a `seats` count; `catalogPresentation.services[partyServiceId]` gives a party-size label (e.g. `"Party of 4"`). `branding` has its own palette and `logoPath: 'src/branding/logo.svg'`. None of this is nested inside `engineConfig`.

**Clock** (`clocks.ts`): `DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z'` (Demo_Instant), identical to the MCP server's own default fixed clock, so the example validates unchanged under `packages/mcp`. In Tokyo this instant is Monday 18:00 — a closed day — so every Seed and Demo_Flow local time is Tuesday 2026-12-08 or later, which also exercises the UTC-with-IANA-zone rule (the evening service in Tokyo falls on the next UTC calendar date).

**CapturingEmail**, **Runtime**: same shape as the consultant example.

**Seed_Module** (`seed.ts`): books, among others, `t1`–`t4` for `party-of-2` at one shared Tuesday-evening slot (all four 2-tops occupied), plus a few other appointments spread across party sizes and tables, each at least 120 minutes after the Demo_Instant, inside a service period, outside the holiday, on Tuesday 2026-12-08 or later. `seedDemo(engine, ownerCredential)` books each through `engine.bookDirect`, stopping at the first rejection and returning the engine error with `idempotencyKey`/`engineCode` in `details`.

**Demo_Flow** (`demo-flow.ts`): `runDemoFlow(runtime)` returns a `DemoReport`. Steps: (1) load config and seed; (2) show availability for `party-of-4` on one day; (3) hold a Table for a `party-of-4`; (4) confirm it with the emailed code and show the `Management_Token`; (5) reschedule it; (6) cancel it; (7) a second party requests the same Table/slot and is rejected `SLOT_UNAVAILABLE`; (8) request availability for `party-of-2` at the Seed slot where `t1`–`t4` are fully booked and show only `t5`/`t6` offered, then request availability for `party-of-2` at a free slot and show `t1`–`t4` offered. Pure function of the runtime; prints nothing.

**CLI** (`demo.ts`): same shape as the consultant's.

## Data Models

Reuses `@bookbone/core` types unchanged (`EngineConfig`, `ServiceId`, `StaffMemberId`, `Customer`, `BookDirectResult`, `Slot`, `BookingError`, `Result`). `StaffMemberId` values are table ids (`t1`..`t8`); `ServiceId` values are party-size ids. No new engine types.

## Error Handling

Every engine call checked against `Result.ok`; failures propagate as a failed `DemoStepResult` or a returned `BookingError` from `seedDemo`, matching the consultant example's pattern.

## MCP Wiring

No code change in `packages/mcp`. `packages/mcp/bin/server.ts --config examples/restaurant/src/bookbone.config.ts --seed examples/restaurant/src/seed.ts` loads `engineConfig`/`catalogPresentation`/`seedDemo` exactly as it does for the other two examples.

## Testing Strategy

Static configuration, a fixed seed list and a fixed scripted demo — the engine's own invariants (no double booking, idempotency, hold/confirm/cancel, DST/UTC handling) are already covered by property-based tests in `packages/core`. Per the PBT applicability rules, this design has **no Correctness Properties section**; testing is unit/integration only, and all test tasks are required (none optional):

- `config.test.ts`: `engine.loadConfig(engineConfig)` returns `ok`; each Party_Service's eligible Tables match the specification; Monday has no working hours for any Table; lead time/hold/cancellation values match; `@example.com` emails only; no secret-like strings.
- `seed.test.ts`: `seedDemo` books every appointment and returns one result per entry; every local start is Tuesday 2026-12-08 or later, inside a service period, outside the holiday, at least 120 minutes after the Demo_Instant; running `seedDemo` twice leaves one booking per idempotency key; `t1`–`t4` are all booked for `party-of-2` at the shared slot.
- `demo-flow.test.ts`: the flow completes all steps `ok` at the Demo_Instant; the step 7 rival request is rejected `SLOT_UNAVAILABLE`; the step 8 party-of-2 request at the full slot offers only `t5`/`t6`, and at a free slot offers `t1`–`t4`; running the flow twice on fresh runtimes produces deep-equal reports.
- `runtime.test.ts`: `createLocalRuntime` wires a working engine with no network access.
- `architecture.test.ts`: mirrors the consultant's import allow-list, forbidden-import and root-wiring checks, extended to forbid importing from `examples/barbershop` and `examples/consultant`.
