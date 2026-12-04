# Implementation Plan: Consultant Example

## Overview

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Make sure that each prompt builds on the previous prompts, and ends with wiring things together. There should be no hanging or orphaned code that isn't integrated into a previous step. Focus ONLY on tasks that involve writing, modifying, or testing code.

Builds `examples/consultant` (TypeScript, `@bookbone/example-consultant`) mirroring `examples/barbershop` with no shared code and no change to `packages/core` or `packages/mcp`. No property-based tests: this example is static configuration plus fixed scripts (see design's Testing Strategy), so tests are unit/integration only.

## Tasks

- [x] 1. Scaffold the package and clock/email helpers
  - Create `examples/consultant/package.json` (`@bookbone/example-consultant`, private, `"type": "module"`, single dependency `@bookbone/core` pinned to the exact version in `packages/core/package.json`, script `"demo": "tsx src/demo.ts"`), `examples/consultant/tsconfig.json` extending `../../tsconfig.base.json`.
  - Create `examples/consultant/src/clocks.ts` with `FixedClock`, `SystemClock` and `DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z'` (the Demo_Instant), copied minimal from the barbershop's `clocks.ts`.
  - Create `examples/consultant/src/capturing-email.ts` with `CapturingEmail` and `extractConfirmationCode`, copied minimal from the barbershop's.
  - _Requirements: 5.1, 5.2, 5.3_

- [x] 2. Presentation, branding and engine configuration
  - [x] 2.1 Create `src/presentation.ts`
    - Export `catalogPresentation` (display names/descriptions/prices in USD for `intro-call`, `strategy-session`, `workshop`; display names for `priya` and `tom`) and `branding` (name "Atlas Strategy Studio", tagline, a palette distinct from the barbershop, `logoPath`).
    - _Requirements: 1.5_
  - [x] 2.2 Create `src/bookbone.config.ts`
    - Export `engineConfig`: `businessTimeZone: 'America/Los_Angeles'`, the three services with their durations/buffers/eligible staff, `priya`/`tom` Monday–Friday working hours with a lunch gap, holiday `2026-12-25`, `tom` time off `2026-12-14`–`2026-12-15`, `minimumLeadTimeMinutes: 240`, `holdDurationMinutes: 20`, `cancellationDeadlineMinutes: 1440`.
    - Re-export `catalogPresentation` and `branding` from `./presentation.js`; export `businessName` and `bookingModel = 'services'`.
    - _Requirements: 1.1, 1.2, 1.3, 1.5_
  - [x]* 2.3 Write unit tests for the configuration
    - `test/config.test.ts`: `engine.loadConfig(engineConfig)` returns `ok`; per-service eligible staff differ as specified; lead time/hold/cancellation values match; all seed-visible emails end in `@example.com`; no Stripe/AWS key pattern in `bookbone.config.ts`/`presentation.ts`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [x] 3. Runtime wiring
  - [x] 3.1 Create `src/runtime.ts`
    - Implement `createLocalRuntime(options)`: `MemoryStorageAdapter`, `ConsoleEmailAdapter` wrapped by `CapturingEmail` (or a silent `EmailPort` when `quietEmail`), `FixedClock` by default (`BOOKBONE_DEMO_CLOCK=system` → `SystemClock`), owner credential from `BOOKBONE_OWNER_API_KEY` or random, `createEngine(...)`.
    - _Requirements: 3.3, 5.1_
  - [x]* 3.2 Write a unit test for the runtime
    - `test/runtime.test.ts`: `createLocalRuntime()` returns an engine that accepts `loadConfig`, and the clock returns the Demo_Instant by default.
    - _Requirements: 3.3_

- [x] 4. Seed data
  - [x] 4.1 Create `src/seed.ts`
    - Define `seedAppointments` (5–6 entries across both staff and all three services) and `seedDemo(engine, ownerCredential)` booking each via `engine.bookDirect`, stopping at the first rejection and returning the engine error with `idempotencyKey`/`engineCode` in `details`, matching the barbershop's seed shape.
    - Choose every `start` on a weekday at least 240 minutes after the Demo_Instant, inside working hours, outside the lunch gap, the holiday and `tom`'s time off.
    - _Requirements: 2.1, 2.2, 2.3_
  - [x]* 4.2 Write unit tests for the seed
    - `test/seed.test.ts`: `seedDemo` books every appointment and returns one result per entry; every appointment's local start satisfies the weekday/hours/holiday/time-off/lead-time constraints; running `seedDemo` twice leaves exactly one booking per idempotency key; a crafted appointment with no eligible staff is rejected and the returned error carries that `idempotencyKey`.
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 5. Checkpoint — ensure configuration and seed tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Demo flow and CLI
  - [x] 6.1 Create `src/demo-flow.ts`
    - Implement `runDemoFlow(runtime)`: load config and seed, list `intro-call` availability, hold+confirm+reschedule+cancel an Intro call, hold+confirm a Strategy session with `priya`, attempt and reject a second hold on the same consultant/time, returning a `DemoReport` of `DemoStepResult[]` with no printing.
    - _Requirements: 3.1, 3.2, 3.3_
  - [x] 6.2 Create `src/demo.ts`
    - CLI entry: check Node major against `.nvmrc`, run `createLocalRuntime({ quietEmail: true })` then `runDemoFlow`, print each step and its captured emails, exit code from `report.allOk`.
    - _Requirements: 3.1_
  - [x]* 6.3 Write unit tests for the demo flow
    - `test/demo-flow.test.ts`: all steps report `ok` at the Demo_Instant; the second Strategy-session hold fails with `SLOT_UNAVAILABLE` and the original booking is unaffected; two independent runs at the Demo_Instant produce deep-equal reports; a forced invalid confirmation code stops the flow and marks that step failed.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 7. Checkpoint — ensure demo flow tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Architecture test and root wiring
  - [x] 8.1 Create `test/architecture.test.ts`
    - Mirror the barbershop's import allow-list, forbidden-import and package/root-wiring checks; extend the forbidden-import pattern to also flag any import from `examples/barbershop`.
    - _Requirements: 5.1, 5.2, 5.3, 5.4_
  - [x] 8.2 Wire the root `package.json`
    - Add scripts `"demo:consultant": "tsx examples/consultant/src/demo.ts"` and `"mcp:consultant": "tsx packages/mcp/bin/server.ts --config examples/consultant/src/bookbone.config.ts --seed examples/consultant/src/seed.ts"`. Run `npm install` to refresh `package-lock.json` for the new workspace package only.
    - _Requirements: 4.1, 4.2_

- [x] 9. Documentation
  - [x] 9.1 Write `examples/consultant/README.md`
    - Describe Atlas Strategy Studio, how to run `npm run demo:consultant`, and the Kiro MCP server entry (JSON snippet matching `mcp:consultant`) for the user to paste into `.kiro/settings/mcp.json`.
    - _Requirements: 4.3_
  - [x] 9.2 Update `CHANGELOG.md` and the root `README.md`
    - Add an `[Unreleased]` entry for the consultant example; link both `examples/barbershop` and `examples/consultant` from the root README as the two example applications.
    - _Requirements: 5.5_

- [-] 10. Final checkpoint — ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- No property-based tests are included: the design has no Correctness Properties section because this example is static configuration and fixed scripts over an engine whose own invariants are already covered by property tests in `packages/core`.
- Each task references specific requirements for traceability.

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
    { "id": 9, "tasks": ["6.3", "8.1"] },
    { "id": 10, "tasks": ["7"] },
    { "id": 11, "tasks": ["8.2"] },
    { "id": 12, "tasks": ["9.1", "9.2"] },
    { "id": 13, "tasks": ["10"] }
  ]
}
```
