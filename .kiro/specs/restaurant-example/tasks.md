# Implementation Plan: Restaurant Example

## Overview

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Make sure that each prompt builds on the previous prompts, and ends with wiring things together. There should be no hanging or orphaned code that isn't integrated into a previous step. Focus ONLY on tasks that involve writing, modifying, or testing code.

Builds `examples/restaurant` (TypeScript, `@bookbone/example-restaurant`) mirroring `examples/consultant` in shape, with no shared code with any other example and no change to `packages/core` or `packages/mcp`. No property-based tests: this example is static configuration plus fixed scripts (see design's Testing Strategy), so tests are unit/integration only, and all test sub-tasks below are required, not optional.

Constraint on scope: no task in this plan may modify `examples/barbershop/package.json`, anything under `examples/barbershop/web/`, or `package-lock.json`. The only change allowed to the root `package.json` is adding the two scripts named in task 6.2. The final task does not commit; the orchestrator commits from a clean worktree.

## Tasks

- [x] 1. Scaffold the package, clock/email helpers and branding asset
  - Create `examples/restaurant/package.json` (`@bookbone/example-restaurant`, private, `"type": "module"`, single dependency `@bookbone/core` pinned to the exact version in `packages/core/package.json`, script `"demo": "tsx src/demo.ts"`) and `examples/restaurant/tsconfig.json` extending `../../tsconfig.base.json`.
  - Create `examples/restaurant/src/clocks.ts` with `FixedClock`, `SystemClock` and `DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z'`, copied minimal from the consultant's `clocks.ts`.
  - Create `examples/restaurant/src/capturing-email.ts` with `CapturingEmail` and `extractConfirmationCode`, copied minimal from the consultant's.
  - Create `examples/restaurant/src/branding/logo.svg` (a simple placeholder mark).
  - _Requirements: 5.1, 5.2, 5.3_

- [x] 2. Presentation, branding and engine configuration
  - [x] 2.1 Create `src/presentation.ts`
    - Export `catalogPresentation.staff` keyed by `t1`..`t8` with a display name (e.g. `"Table 3 (window, seats 2)"`) and a seat count per table; `catalogPresentation.services` keyed by `party-of-2`, `party-of-4`, `party-of-6` with a party-size label; `branding` (name "Nori Dining", tagline, its own palette distinct from barbershop and consultant, `logoPath: 'src/branding/logo.svg'`).
    - _Requirements: 1.6_
  - [x] 2.2 Create `src/bookbone.config.ts`
    - Export `engineConfig`: `businessTimeZone: 'Asia/Tokyo'`; eight Tables `t1`-`t8` (capacity 1) with working hours Tuesday-Sunday 11:30-14:30 and 17:30-22:00 and no Monday interval; services `party-of-2` (90/15, eligible `t1`-`t6`), `party-of-4` (105/15, eligible `t5`,`t6`,`t7`), `party-of-6` (120/15, eligible `t7`,`t8`); one holiday date; `minimumLeadTimeMinutes: 120`, `holdDurationMinutes: 15`, `cancellationDeadlineMinutes: 240`.
    - Re-export `catalogPresentation` and `branding` from `./presentation.js`; export `businessName = 'Nori Dining'` and `bookingModel = 'tables'`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6_
  - [x] 2.3 Write unit tests for the configuration
    - `test/config.test.ts`: `engine.loadConfig(engineConfig)` returns `ok`; each Party_Service's eligible Tables match the spec; every Table has no Monday working-hours interval; lead time/hold/cancellation values match; all seed-visible emails end in `@example.com`; no secret-like string in `bookbone.config.ts`/`presentation.ts`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

- [x] 3. Runtime wiring
  - [x] 3.1 Create `src/runtime.ts`
    - Implement `createLocalRuntime(options)`: `MemoryStorageAdapter`, `ConsoleEmailAdapter` wrapped by `CapturingEmail` (or a silent `EmailPort` when `quietEmail`), `FixedClock` by default (`BOOKBONE_DEMO_CLOCK=system` switches to `SystemClock`), owner credential from `BOOKBONE_OWNER_API_KEY` or random, `createEngine(...)`.
    - _Requirements: 3.6_
  - [x] 3.2 Write a unit test for the runtime
    - `test/runtime.test.ts`: `createLocalRuntime()` returns an engine that accepts `loadConfig`, and the default clock returns the Demo_Instant.
    - _Requirements: 3.6_

- [x] 4. Seed data
  - [x] 4.1 Create `src/seed.ts`
    - Define `seedAppointments` including a shared slot where `t1`-`t4` are all booked for `party-of-2`, plus other appointments spread across party sizes and tables, every local start on Tuesday 2026-12-08 or later, inside a service period, outside the holiday, at least 120 minutes after the Demo_Instant.
    - Implement `seedDemo(engine, ownerCredential)` booking each via `engine.bookDirect`, stopping at the first rejection and returning the engine error with `idempotencyKey`/`engineCode` in `details`.
    - _Requirements: 2.1, 2.2, 2.3, 2.7_
  - [x] 4.2 Write unit tests for the seed
    - `test/seed.test.ts`: `seedDemo` books every appointment and returns one result per entry; every local start satisfies the day/hours/holiday/lead-time constraints; running `seedDemo` twice leaves exactly one booking per idempotency key; `t1`-`t4` are confirmed for `party-of-2` at the shared slot; a crafted appointment with no eligible table is rejected and the error carries that `idempotencyKey`.
    - _Requirements: 2.1, 2.2, 2.3, 2.6, 2.7_

- [x] 5. Checkpoint — ensure configuration, runtime and seed tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Demo flow, CLI and architecture test
  - [x] 6.1 Create `src/demo-flow.ts`
    - Implement `runDemoFlow(runtime)`: load config and seed; show availability for `party-of-4`; hold a Table for a `party-of-4`, confirm it with the emailed code and show the `Management_Token`; reschedule it; cancel it; have a second party request the same Table/slot and show `SLOT_UNAVAILABLE`; request `party-of-2` availability at the full `t1`-`t4` slot and show only `t5`/`t6` offered, then at a free slot and show `t1`-`t4` offered; return a `DemoReport` of `DemoStepResult[]` with no printing.
    - _Requirements: 3.1, 3.2, 3.3, 3.5_
  - [x] 6.2 Create `src/demo.ts` and add the root scripts
    - CLI entry mirroring the consultant's `demo.ts` (Node version check, `createLocalRuntime({ quietEmail: true })`, run the flow, print steps and emails, exit code from `report.allOk`).
    - Add `"demo:restaurant": "tsx examples/restaurant/src/demo.ts"` and `"mcp:restaurant": "tsx packages/mcp/bin/server.ts --config examples/restaurant/src/bookbone.config.ts --seed examples/restaurant/src/seed.ts"` to the root `package.json` scripts, alongside the existing `demo:consultant`/`mcp:consultant` entries, with no other change to that file.
    - _Requirements: 3.1, 4.1, 4.2_
  - [x] 6.3 Write unit tests for the demo flow
    - `test/demo-flow.test.ts`: all steps report `ok` at the Demo_Instant; the rival request fails with `SLOT_UNAVAILABLE`; the party-of-2 fallback step offers `t5`/`t6` at the full slot and `t1`-`t4` at a free slot; two independent runs at the Demo_Instant produce deep-equal reports.
    - _Requirements: 2.4, 2.5, 3.1, 3.2, 3.3, 3.4_
  - [x] 6.4 Create `test/architecture.test.ts`
    - Mirror the consultant's import allow-list and forbidden-import checks; extend the forbidden-import pattern to flag any import from `examples/barbershop` or `examples/consultant`; assert the package declares only `@bookbone/core` as a dependency.
    - _Requirements: 4.3, 5.1, 5.2_

- [x] 7. Checkpoint — ensure demo flow and architecture tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Documentation
  - [x] 8.1 Write `examples/restaurant/README.md`
    - Describe Nori Dining, how to run `npm run demo:restaurant`, the Kiro MCP server entry named `bookbone-restaurant` (same shape as the barbershop entry in `.kiro/settings/mcp.json`, shown as a JSON snippet for the reader to paste, since this task may not write to `.kiro/settings`), and the Limitations_Notice (no per-booking notes, no deposit, no table combining, no seat-level capacity; the engine stores only customer name and email).
    - _Requirements: 5.4, 5.5_
  - [x] 8.2 Update `CHANGELOG.md` and the root `README.md`
    - Add an `[Unreleased]` entry for the restaurant example and the two root scripts.
    - Update the root README's examples section to list three examples and state that barbershop and consultant demonstrate services with staff, restaurant demonstrates tables expressed as resources, and classes is not built. Make no other change to the root README or to `examples/barbershop`.
    - _Requirements: 5.6, 5.7_

## Notes

- Tasks have no optional (`*`) sub-tasks: every test task in this plan is required.
- No property-based tests: the design has no Correctness Properties section, matching the consultant example's rationale.
- No task commits. The final commit is made by the orchestrator from a clean worktree, after confirming the user's own uncommitted changes in `examples/barbershop` and the root `package-lock.json` are untouched.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3", "3.1"] },
    { "id": 4, "tasks": ["3.2", "4.1"] },
    { "id": 5, "tasks": ["4.2"] },
    { "id": 6, "tasks": ["5"] },
    { "id": 7, "tasks": ["6.1"] },
    { "id": 8, "tasks": ["6.2"] },
    { "id": 9, "tasks": ["6.3", "6.4"] },
    { "id": 10, "tasks": ["7"] },
    { "id": 11, "tasks": ["8.1", "8.2"] }
  ]
}
```
