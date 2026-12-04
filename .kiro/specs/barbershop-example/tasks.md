# Implementation Plan: Barbershop Example

## Overview

This plan implements `examples/barbershop` in TypeScript, following the approved design. It does not touch `packages/core`. The order is: ADR 0012 for `tsx` first (tech.md requires an ADR before a new dependency), then the workspace scaffold and root wiring, then the data modules (presentation, engine config, seed), then the local runtime (clocks, capturing email, factory), then the demo flow and the thin CLI, then the cross-cutting architecture test, and finally the README and CHANGELOG.

The example contains no booking logic. Every rule comes from the public API of `@bookbone/core`. If a symbol the example needs is not exported by `@bookbone/core`, stop and report it as a dependency on a small export addition to `packages/core` (Requirement 1.7). Do not import an internal path and do not edit `packages/core`.

The two fast-check properties from the design are their own sub-tasks, placed next to the code they check. Each uses `numRuns: 100` or more where it generates input and carries the tag `Feature: barbershop-example, Property N: <title>`. Tests use the `FixedClock` and never read the system clock.

## Tasks

- [x] 1. ADR 0012 for `tsx`
  - [x] 1.1 Create ADR 0012
    - Create `docs/adr/0012-tsx-for-running-typescript-examples.md` with the exact text from the design section "ADR 0012 (new)": Status `Accepted`, Context, Decision, Consequences. Follow the format of ADRs 0001 to 0011.
    - _Requirements: 8.4_
  - [x] 1.2 Add ADR 0012 to the ADR index
    - Add the row `[0012](0012-tsx-for-running-typescript-examples.md) | Use tsx to run TypeScript examples | Accepted` to the table in `docs/adr/README.md`, keeping the column alignment of the existing rows (run Prettier on the file).
    - _Requirements: 8.4_

- [x] 2. Workspace scaffold and root wiring
  - [x] 2.1 Create the example package scaffold
    - Create `examples/barbershop/package.json`: private, `"type": "module"`, a `demo` script (`tsx src/demo.ts`), and a single dependency `@bookbone/core` pinned to the exact version of `packages/core/package.json` (read it, do not guess). Add no other dependency.
    - Create `examples/barbershop/tsconfig.json` extending `../../tsconfig.base.json` and including `src/**/*.ts` and `test/**/*.ts`.
    - Create `examples/barbershop/.env.example` with placeholder values for `BOOKBONE_OWNER_API_KEY` (empty or `replace-me`) and `BOOKBONE_DEMO_CLOCK` (commented as optional, `system` or unset).
    - Create the placeholder logo `examples/barbershop/src/branding/logo.svg` (a small, original SVG with no external references).
    - _Requirements: 1.1, 1.2, 5.6, 8.1_
  - [x] 2.2 Update the root `package.json` and the lockfile
    - Add `"examples/*"` to `workspaces`. Add `"tsx": "4.23.15"` (exact, no `^` or `~`) to `devDependencies`. Add the scripts `"dev": "tsx examples/barbershop/src/demo.ts"` and `"demo:barbershop": "tsx examples/barbershop/src/demo.ts"`.
    - Run `npm install` to update `package-lock.json`. Confirm the diff only adds the workspace entry of the example and the entries of `tsx` and its transitive dependencies, and that `packages/core` is unchanged.
    - _Requirements: 1.4, 1.5, 1.6, 8.2, 8.4_
  - [x] 2.3 Update the root `tsconfig.json` and `vitest.config.ts`
    - Extend the `include` of `tsconfig.json` with `examples/*/src/**/*.ts` and `examples/*/test/**/*.ts`.
    - Extend the `include` of `vitest.config.ts` with `examples/*/src/**/*.test.ts` and `examples/*/test/**/*.test.ts`.
    - Leave `eslint.config.js` unchanged, as the design specifies.
    - _Requirements: 1.4, 9.1, 9.12_

- [x] 3. Presentation data and engine configuration
  - [x] 3.1 Implement the presentation module
    - Create `examples/barbershop/src/presentation.ts` with the `ServicePresentation`, `StaffPresentation`, `CatalogPresentation` and `Branding` interfaces from the design, and the data: display name, short description and display price (amount, currency) for `mens-cut`, `beard-trim` and `color`; display name for `marco`, `lucia` and `diego`; Branding with business name, tagline, three `#RRGGBB` colors and `logoPath` pointing to `src/branding/logo.svg`.
    - Use fictional names only. Comment that the display price is informational and never used in a calculation.
    - _Requirements: 3.1, 3.3, 3.4, 3.5, 2.10_
  - [x] 3.2 Implement the barbershop config module
    - Create `examples/barbershop/src/bookbone.config.ts` exporting the business name, the booking model value `services`, `engineConfig` (the exact values from the design: `Europe/Madrid`, three services, three staff with `marco` on a split shift Tuesday to Saturday and a `2026-12-24` to `2026-12-26` time off, four holidays including `2026-12-08`, lead time 60, hold 15, max attempts 5, cancellation deadline 120, key retention 1440), and re-export `catalogPresentation` and `branding` as siblings, never nested in `engineConfig`.
    - Import only types and symbols exported by `@bookbone/core`. Export plain data with no functions and no engine calls. No secret, real email or real person name.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.10, 3.4, 1.3_
  - [x] 3.3 Write unit tests for the configuration
    - Create `examples/barbershop/test/config.test.ts`: `loadConfig(engineConfig)` returns ok and an equal config; a copy with an invalid IANA zone returns `VALIDATION_ERROR`; a copy where an `eligibleStaff` entry names a nonexistent staff member returns `VALIDATION_ERROR`; the shop has no working hours on Sunday and Monday; `marco` has two intervals on each working day; `mens-cut` and `beard-trim` share at least two staff.
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 9.2_
  - [x] 3.4 Write property test for permutation invariance of the configuration
    - **Property 1: The example's `EngineConfig` always passes engine validation**
    - Add to `examples/barbershop/test/config.test.ts`. Permute `services`, `staff`, `holidays` and each staff member's `workingHours` and `timeOff` independently (use `fc.shuffledSubarray` with the full array or a small Fisher-Yates driven by `fc.integer` if no permutation arbitrary exists in the pinned `fast-check`). Assert `loadConfig` is ok and the result equals the original as a set of deep-equal entries. Use `numRuns: 100` or more.
    - **Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**
  - [x] 3.5 Write unit tests for presentation and branding consistency
    - Create `examples/barbershop/test/presentation.test.ts`: every service and staff identifier of `engineConfig` has a presentation entry and every presentation key exists in `engineConfig`, with the offending identifier named in the failure message; every Branding color matches `/^#[0-9A-Fa-f]{6}$/`; `branding.logoPath` resolves to an existing file inside the example; `engineConfig` has no field outside the `EngineConfig` shape (no price, no color).
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6, 9.3_

- [x] 4. Local runtime and seed data
  - [x] 4.1 Implement the clocks
    - Create `examples/barbershop/src/clocks.ts` with `FixedClock` (implements `ClockPort`, returns the configured UTC instant with millisecond precision, changes only through `advance(seconds)`) and `SystemClock` (implements `ClockPort`, returns the machine's current UTC instant). Export `DEFAULT_FIXED_INSTANT` as `2026-12-07T09:00:00.000Z`.
    - The `SystemClock` is the only place that reads real time, and it does so through the injected port, not in the flow.
    - _Requirements: 5.3, 5.4, 9.1_
  - [x] 4.2 Implement the capturing email adapter
    - Create `examples/barbershop/src/capturing-email.ts` with `CapturedMessage`, `CapturingEmail` (forwards each message unchanged to the wrapped `EmailPort`, returns the inner result, records a copy with a sequence index) and `extractConfirmationCode(message)` using the 8-character unambiguous alphabet regex from the design.
    - _Requirements: 5.2, 5.10_
  - [x] 4.3 Implement the seed data
    - Create `examples/barbershop/src/seed.ts` with `SeedAppointment`, `seedAppointments` (between 3 and 10 entries across several services, staff and days, customers fictional with `@example.com` emails, a fixed idempotency key like `seed-001` per entry, local wall-clock starts in `Europe/Madrid`, each later than `DEFAULT_FIXED_INSTANT` plus 60 minutes, on valid slots, away from `2026-03-29` and `2026-10-25`) and `seedDemo(engine, ownerCredential)`.
    - `seedDemo` calls `engine.bookDirect` once per entry with the Owner_Credential and its key, never writes to storage, stops at the first error and returns it with the `idempotencyKey` of the failing appointment and the engine error code in `details`.
    - _Requirements: 4.1, 4.2, 4.3, 4.5, 4.6, 1.1_
  - [x] 4.4 Implement the local runtime factory
    - Create `examples/barbershop/src/runtime.ts` with `LocalRuntime` and `createLocalRuntime()`: use `SystemClock` only when `BOOKBONE_DEMO_CLOCK` is `system`, otherwise `FixedClock(DEFAULT_FIXED_INSTANT)`; wrap `ConsoleEmailAdapter` in `CapturingEmail`; use `BOOKBONE_OWNER_API_KEY` when non-empty after trimming, otherwise 16 random bytes from `node:crypto` as hex; give the same clock to `MemoryStorageAdapter` and `createEngine`.
    - Return `{ engine, clock, capturingEmail, ownerCredential }`. Open no network connection and read no cloud credential.
    - _Requirements: 5.1, 5.4, 5.5, 5.8, 5.9, 1.3_
  - [x] 4.5 Write unit tests for clocks, capturing email and runtime
    - Create `examples/barbershop/test/clocks.test.ts`, `capturing-email.test.ts` and `runtime.test.ts`: `FixedClock` returns the same instant until advanced and then the advanced instant with millisecond precision; `CapturingEmail` forwards the message unchanged, returns the inner result and records it; `extractConfirmationCode` finds a code in a console-style body and returns `undefined` otherwise; the runtime uses `FixedClock` by default and with any value other than `system`; the runtime uses the given `BOOKBONE_OWNER_API_KEY` and generates a distinct credential of at least 128 bits otherwise (set and restore environment variables inside each test).
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.8, 5.9, 9.1_
  - [x] 4.6 Write unit tests for the seed data
    - Create `examples/barbershop/test/seed.test.ts`: `seedDemo` against a fresh runtime creates one confirmed booking per appointment; a second run with the same storage and keys leaves the booking count unchanged; a deliberately broken entry (invalid staff assignment) makes `seedDemo` return an error naming that entry's key and the error code, and later entries are not booked; all emails end in `@example.com`; the seed count is between 3 and 10.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 9.9_

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Demo flow and CLI
  - [x] 6.1 Implement the demo flow module
    - Create `examples/barbershop/src/demo-flow.ts` with `DemoStepResult`, `DemoReport` and `runDemoFlow(runtime)`. Push exactly one `DemoStepResult` per numbered step: (1) `loadConfig` and `seedDemo`, business name, zone and seed count; (2) `getAvailability` for `mens-cut` over five local dates from the Fixed_Clock local date, local start, UTC instant and staff display name for the first slots of each date, and the holiday reason on `2026-12-08` taken from `engineConfig.holidays`, not a per-date string; (3) `createHold` on the first slot using staff assignments from its `blocks`; (4) `confirmHold` with the code from `extractConfirmationCode`, throwing `No Confirmation_Code found for hold <id>` when missing; (5) `reschedule` with the Management_Token only; (6) `cancel` with the Management_Token only, then availability again showing the released slot; (7) multi-service `mens-cut` then `beard-trim` with hold and confirm, printing staff, start and end per service and whether the blocks are consecutive from the returned data; (8) a second hold on the same staff member and an overlapping start with another customer and key, where `SLOT_UNAVAILABLE` is `ok: true`, a successful hold is `ok: false`, and availability is read again to show the slot is still not offered.
    - Use a distinct idempotency key per mutation. Redact the Owner_Credential everywhere. Show the Management_Token only in the step that receives it, with a note that it is shown for the demo only. Print no customer names or emails outside the console email message. No overlap check of its own. No `process.exit`, no direct writes to stdout.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.12, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 5.7, 5.10_
  - [x] 6.2 Implement the thin CLI entry
    - Create `examples/barbershop/src/demo.ts`: check the Node major version against `.nvmrc` first and stop with a message naming the required version and exit code 1 when it differs; then call `createLocalRuntime()`, `runDemoFlow`, print each step as `OK` or `FAIL` with title and detail on standard output, and set `process.exitCode` to 0 when `report.allOk` and 1 otherwise.
    - Confirm the console email adapter output goes to standard output and engine log records go to standard error. If the engine logs to a different stream, report it instead of redirecting inside the example.
    - Keep the file free of booking logic. Use only `node:` built-ins that are not network modules.
    - _Requirements: 6.10, 6.11, 8.1, 8.3, 8.5, 8.7, 5.7_
  - [x] 6.3 Write integration tests for the demo flow
    - Create `examples/barbershop/test/demo-flow.test.ts`. Build one runtime per test (fresh storage, `FixedClock` at the default instant) and call `runDemoFlow` and the engine directly, never a subprocess. Assert: availability is non-empty on an open Tuesday, empty on the Monday closed day, empty on `2026-12-08`, empty on a Sunday, and excludes `marco` on `2026-12-24`; a hold is not a confirmed booking until `confirmHold` gets the captured code and a wrong code returns `UNAUTHORIZED`; reschedule and cancel succeed with the Management_Token alone and the released slot is offered again; the multi-service booking has `blocks[0].end === blocks[1].start`; the double booking returns `SLOT_UNAVAILABLE` and availability is unchanged; advancing the `FixedClock` past `holdDurationMinutes` makes `confirmHold` return `HOLD_EXPIRED` and frees the slot; the full report has `allOk === true` and its text never contains the Owner_Credential.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 7.1, 7.2, 7.3, 7.4, 7.5, 9.4, 9.5, 9.6, 9.7, 9.8_
  - [x] 6.4 Write property test for deterministic demo runs
    - **Property 2: The demo flow is deterministic under the Fixed Clock**
    - Add to `examples/barbershop/test/demo-flow.test.ts`. Run `runDemoFlow` twice on two fresh runtimes at the same instant. After masking hold and booking identifiers, confirmation codes and management tokens with a redaction helper, assert both reports have the same `title`, `ok` and `detail` at every index, no step failed, and the joined output contains `SLOT_UNAVAILABLE` and `cancelled`. The design allows a plain two-run `it()` since there is no generated input; if wrapped in `fc.assert`, `numRuns` may be 1.
    - **Validates: Requirements 8.6, 9.11**

- [x] 7. Architecture checks
  - [x] 7.1 Write the architecture and policy test
    - Create `examples/barbershop/test/architecture.test.ts`, following `packages/core/src/architecture.test.ts`. Read `examples/barbershop/src/**/*.ts` as text and assert: every import is `@bookbone/core`, a relative path inside the example, or a `node:` built-in that is not a network module (`node:http`, `node:https`, `node:http2`, `node:net`, `node:tls`, `node:dgram`, `node:dns`); no import mentions an adapter package, the AWS SDK or a `packages/core` path; no string in `bookbone.config.ts` or `presentation.ts` matches `sk_live_`, `sk_test_`, `AKIA` or `ASIA` key patterns; `examples/barbershop/package.json` is private and depends only on `@bookbone/core`; the root `package.json` declares `tsx` under `devDependencies` with no `^` or `~`, lists `examples/*` in `workspaces` and has the `dev` and `demo:barbershop` scripts; `docs/adr/README.md` lists ADR 0012 and the ADR file exists.
    - _Requirements: 1.2, 1.3, 1.4, 2.10, 8.2, 8.4, 9.10_

- [x] 8. Documentation and changelog
  - [x] 8.1 Write the example README
    - Create `examples/barbershop/README.md` in English: what the example shows, Node 22 (from `.nvmrc`), the exact commands (`npm install`, `npm run dev`, `npm run demo:barbershop`), a real excerpt of the demo output (run it once and paste the relevant lines) covering the hold, the confirmation, the multi-service booking and the `SLOT_UNAVAILABLE` rejection, the files to edit to adapt it (`bookbone.config.ts`, `presentation.ts`, branding, `seed.ts`) and that engine code is not edited, the variables `BOOKBONE_DEMO_CLOCK` and `BOOKBONE_OWNER_API_KEY` (neither required), the notes that the price is informational, there are no deposits, and classes and tables belong to other examples, and links to `docs/booking-invariants` source rules and ADRs 0001, 0004 and 0007.
    - Link the booking invariants to the file that holds them in the repository (check the path before linking).
    - _Requirements: 8.2, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_
  - [x] 8.2 Update the CHANGELOG and the root README
    - Add an entry under `[Unreleased]` in `CHANGELOG.md` for the barbershop example, the `examples/*` workspace change, the `dev` and `demo:barbershop` scripts, and the `tsx` development dependency (ADR 0012).
    - Add a link to `examples/barbershop/README.md` in the root `README.md`.
    - _Requirements: 10.7_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.
  - Run `npm test`, `npm run lint`, `npm run typecheck` and `npm run format:check` from the root, run `npm run dev` once to confirm exit code 0, and confirm `git status` shows no change under `packages/core`.
  - _Requirements: 1.6, 8.3, 9.12_

## Notes

- The test sub-tasks are required, not optional, because Requirement 9 makes the automated tests part of the deliverable. The two property tests (3.4 and 6.4) are the only property-based tests, as the design states.
- Each task references specific requirements for traceability.
- Checkpoints ensure incremental validation.
- `packages/core` must stay unchanged. A missing export is reported, not worked around (Requirement 1.7).
- Implementation language is TypeScript, as used in the design.
- `bookbone.config.ts` lives in `examples/barbershop/src/`, following the design's file layout.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3"] },
    { "id": 3, "tasks": ["3.1", "4.1", "4.2", "4.3"] },
    { "id": 4, "tasks": ["3.2", "4.4"] },
    { "id": 5, "tasks": ["3.3", "3.5", "4.5", "4.6"] },
    { "id": 6, "tasks": ["3.4"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.1"] },
    { "id": 9, "tasks": ["6.2", "6.3"] },
    { "id": 10, "tasks": ["6.4", "7.1"] },
    { "id": 11, "tasks": ["8.1", "8.2"] },
    { "id": 12, "tasks": ["9"] }
  ]
}
```
