# Implementation Plan: Booking Engine Core

## Overview

This plan implements the booking engine in `packages/core` in TypeScript, following the approved design. It builds bottom-up: foundation types and ports, then the local adapters, then the domain logic (catalog, availability, holds, bookings), and finally the public engine facade, the ESLint architecture checks, and the cross-cutting property tests.

Every fast-check correctness property from the design is its own sub-task, placed next to the code it checks. Each property test uses `numRuns: 100` or more and carries the tag `Feature: booking-engine-core, Property N: <title>`. Tests inject a fake `ClockPort` and never read the system clock.

## Tasks

- [ ] 1. Foundation: ADR, shared types, ports, and the time module
  - [ ] 1.1 Write the date-library ADR and add the dependency
    - Create `docs/adr/0011-temporal-polyfill-for-time-handling.md` with Status, Context, Decision and Consequences as described in the design section "Required follow-up ADR". Follow the format of the existing ADRs and add the entry to `docs/adr/README.md`.
    - Add `temporal-polyfill` to `packages/core/package.json` with an exact version (`.npmrc` has `save-exact=true`).
    - Add `fast-check` to the dev dependencies of `packages/core` only if it is not already resolvable from the root.
    - _Requirements: 15.11_

  - [ ] 1.2 Define shared types, branded primitives, and the error model
    - Create `packages/core/src/types.ts` with the branded primitives and the data models from the design: `Instant`, `IanaZone`, `ServiceId`, `StaffMemberId`, `HoldId`, `BookingId`, `IdempotencyKey`, `Service`, `StaffMember`, `WorkingHoursRule`, `TimeOffRange`, `Holiday`, `EngineConfig`, `BookingStatus`, `AppointmentBlock`, `Hold`, `Booking`, `Customer`, `IdempotencyRecord`.
    - Create `packages/core/src/errors.ts` with the closed `BookingErrorCode` union, the `BookingError` interface (stable `code`, `message`, optional `details`), and a small local `Result<T, E>` with `ok` and `err` helpers. No external Result library.
    - _Requirements: 1.1, 1.4, 19.6_

  - [ ] 1.3 Define the three ports
    - Create `packages/core/src/ports/clock.ts`, `ports/email.ts`, and `ports/storage.ts` with the interfaces from the design: `ClockPort`, `EmailPort`, `EmailMessage`, `EmailResult`, `StoragePort`, `AppointmentBlockClaim`, `ClaimResult`.
    - Document in comments that `claim` is all-or-nothing, `release` of a free block is a no-op, reads of unknown ids return `undefined`, and the idempotency store is atomic store-if-absent.
    - _Requirements: 6.7, 13.4, 16.1, 16.2, 16.4, 16.5, 16.6, 16.7, 16.8, 17.1, 17.2, 18.1_

  - [ ] 1.4 Implement the `time/` module on top of `temporal-polyfill`
    - Create `packages/core/src/time/index.ts` as the only module that imports `temporal-polyfill`. Export `parseIso`, `formatIso`, `toInstant`, `toZoned`, local-time disambiguation using `disambiguation: 'reject'`, and helpers to list the two valid offsets of an ambiguous local time.
    - Translate `RangeError` from the library into `LOCAL_TIME_NONEXISTENT`, `LOCAL_TIME_AMBIGUOUS` (with both offsets in `details`), or a `VALIDATION_ERROR` for an offset that is not valid for that local time.
    - Reject instants that are not ISO 8601 with an explicit offset. Keep 1-second storage precision.
    - Provide helpers to expand a local date and an `HH:mm` rule to UTC instants, and to compute real elapsed seconds between two instants.
    - _Requirements: 15.1, 15.2, 15.3, 15.6, 15.7, 15.8, 15.9, 15.10, 15.11, 20.1, 20.2, 20.3, 20.4_

  - [ ]* 1.5 Write property test for the local-time round trip
    - Create `packages/core/src/test/arbitraries/` with shared generators for IANA zones with DST (`Europe/Madrid`, `America/New_York`, `Australia/Lord_Howe`, `Pacific/Chatham`), instants, and a curated table of known transition dates.
    - **Property 3: Local-time round trip across DST**
    - Write the test in `packages/core/src/time/index.test.ts`.
    - **Validates: Requirements 15.4, 15.5, 20.11**

- [ ] 2. Local adapters and the Storage_Port contract suite
  - [ ] 2.1 Implement `MemoryStorageAdapter`
    - Create `packages/core/src/adapters/memory-storage.ts` implementing every `StoragePort` operation with no network access and no environment variables.
    - Make `claim` atomic for 1 to 100 blocks: check overlap with the strict rule `a.start < b.end && b.start < a.end`, then register all blocks or none, and report the first conflicting block. Run it synchronously inside one tick so `Promise.all` callers cannot interleave.
    - Implement `release` as idempotent, `putIdempotencyRecordIfAbsent` as atomic store-if-absent that returns the original record on conflict, and honor key retention by treating expired records as absent.
    - Implement `incrementFailedAttempts` as an atomic +1.
    - Store only hashes of the Confirmation_Code and Management_Token, as supplied by the engine.
    - _Requirements: 13.3, 13.4, 13.5, 14.2, 14.7, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.13_

  - [ ] 2.2 Write the Storage_Port contract suite
    - Create `packages/core/src/test/storage-contract.ts` exporting `runStorageContractSuite(makeAdapter: () => StoragePort)`.
    - Cover: all-or-nothing claims, conflict reporting that names the failing block, contiguous blocks that do not overlap, release of a free block without error, reads of unknown ids returning `undefined`, store-if-absent keeping the original value, retention expiry of keys, and atomic failed-attempt counting.
    - Create `packages/core/src/adapters/memory-storage.test.ts` that runs the suite against `MemoryStorageAdapter`.
    - _Requirements: 13.1, 13.2, 13.5, 16.3, 16.4, 16.5, 16.6, 16.8, 16.11_

  - [ ]* 2.3 Write property test for concurrent claims
    - **Property 2: A single winner with concurrent claims (atomic, all-or-nothing)**
    - Add to `packages/core/src/adapters/memory-storage.property.test.ts`. Use `Promise.all` over 2 to 10 overlapping claims, and multi-block claims of 1 to 100 blocks with one forced collision.
    - **Validates: Requirements 4.7, 4.8, 4.9, 12.1, 12.2, 13.3, 13.4, 13.5, 16.2, 16.3, 16.10**

  - [ ] 2.4 Implement `ConsoleEmailAdapter`
    - Create `packages/core/src/adapters/console-email.ts` implementing `EmailPort`. Write recipient, subject, and body to standard output in a single entry, with no network and no credentials.
    - Catch any write failure and return `{ delivered: false, reason }` instead of throwing.
    - _Requirements: 18.2, 18.3, 18.6_

  - [ ]* 2.5 Write unit tests for the console adapter
    - Mock `process.stdout.write`. Assert a single entry containing recipient, subject, and body, and assert that a throwing write yields `delivered: false` without an unhandled exception.
    - Add the tests to `packages/core/src/adapters/console-email.test.ts`.
    - _Requirements: 18.2, 18.3, 18.6_

- [ ] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Configuration, validation, secrets, and idempotency
  - [ ] 4.1 Implement catalog and configuration loading
    - Create `packages/core/src/domain/catalog.ts` with `loadConfig`. Validate Service (id 1 to 64 characters and unique, duration 1 to 1440, buffer 0 to 1440, 1 to 100 unique eligible staff that exist), Staff_Member (capacity 1), the IANA Business_Time_Zone, Working_Hours (end after start, no overlaps per day), Time_Off (end not before start), dated entries (via `time/`), `minimumLeadTimeMinutes` (0 to 525600), `holdDurationMinutes` (1 to 1440), `maxConfirmationAttempts` (1 to 100, default 5), `cancellationDeadlineMinutes` (0 to 525600), and `idempotencyKeyRetentionMinutes` (1 to 10080).
    - Reject the whole configuration with an error naming the entity and field, and keep the previous valid configuration unchanged (swap only after full validation).
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 5.6, 5.7, 5.9, 6.1, 6.2, 7.8, 8.12, 8.13, 11.6, 14.10, 20.8, 20.9_

  - [ ]* 4.2 Write unit tests for configuration boundaries
    - Cover duration 0/1/1440/1441, buffer -1/0/1440/1441, duplicate or missing eligible staff, unknown staff reference, zone typos, `maxConfirmationAttempts` absent/0/1/100/101, retention out of range, lead time out of range, Time_Off reversed, Working_Hours reversed and overlapping.
    - Assert that a rejected configuration leaves the previous one unchanged.
    - Add to `packages/core/src/domain/catalog.test.ts`.
    - _Requirements: 1.2, 1.3, 1.6, 5.6, 5.7, 5.9, 6.2, 8.12, 8.13, 14.10_

  - [ ] 4.3 Implement input validation helpers
    - Create `packages/core/src/domain/validation.ts` with hand-written schema validators for each public operation (no new dependency). Reject unknown fields, missing fields, wrong types, and out-of-range values, naming up to 50 invalid fields in `details.invalidFields`.
    - Validate Customer (name 1 to 100 characters, email 3 to 254 characters with a valid format), `Idempotency_Key` (1 to 128 characters), service sequence size (1 to 10), and the availability interval (end not before start, at most 31 calendar days).
    - Validation must run before any storage effect.
    - _Requirements: 2.6, 2.7, 2.11, 4.6, 7.10, 9.8, 14.1, 14.9, 19.1, 19.2, 19.3, 19.4_

  - [ ] 4.4 Implement secrets handling
    - Create `packages/core/src/domain/secrets.ts`: generate a Confirmation_Code and a Management_Token from a CSPRNG (token at least 128 bits, generated independently of the code), hash both with a non-reversible digest, compare in constant time, and compare the Owner_Credential in constant time.
    - Provide a log-safe email masker (at most 2 visible local-part characters plus the full domain).
    - _Requirements: 7.13, 8.8, 8.14, 8.16, 8.17, 9.4, 16.13, 18.5, 19.5_

  - [ ] 4.5 Implement idempotency handling
    - Create `packages/core/src/domain/idempotency.ts`: payload digest, replay of stored results, key conflict detection, storing business errors as results, and stripping secrets from stored results.
    - On replay of an operation that issued a Management_Token, return the stored result without a token and flag that it was already issued.
    - Use `putIdempotencyRecordIfAbsent` so concurrent same-key calls run the operation once.
    - _Requirements: 7.11, 7.12, 9.7, 11.11, 12.11, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.11, 14.12_

- [ ] 5. Availability
  - [ ] 5.1 Implement availability calculation
    - Create `packages/core/src/domain/availability.ts`: expand Working_Hours to UTC per local date using `time/`, generate candidate starts, and apply the rules in order: Eligible_Staff filter, optional staff filter, Working_Hours containment (`start + Duration <= end`, Buffer not required to fit), Time_Off, Holiday, Minimum_Lead_Time (inclusive at equality), and overlap with active blocks.
    - Support Service_Sequence of 1 to 10 services with per-service staff assignment, the chained blocks (next start equals previous end plus its Buffer), and the single-staff option when one person is eligible for all services.
    - Treat expired holds as released using the clock instant taken at the start of the call. The function must be a pure read and never call a storage mutation.
    - Return Slots with UTC start and end, staff, and the Business_Time_Zone. Resolve local-time bounds through `time/` first and return no slots on rejection.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.8, 6.3, 6.5, 10.2, 15.8, 15.9, 15.10, 20.5_

  - [ ]* 5.2 Write property test for no overlap per resource
    - **Property 1: No overlap per resource**
    - Add to `packages/core/src/domain/availability.test.ts`. Include touching-boundary cases.
    - **Validates: Requirements 2.3, 2.4, 3.2, 3.3, 7.5, 7.9, 10.4, 13.1, 13.2, 13.6**

  - [ ]* 5.3 Write property test for slot duration across clock changes
    - **Property 4: Slot duration across clock changes**
    - Add to `packages/core/src/domain/availability.test.ts`. Use the curated spring-forward and fall-back dates.
    - **Validates: Requirements 3.1, 15.8**

- [ ] 6. Holds, confirmation, bookings, cancellation, and rescheduling
  - [ ] 6.1 Implement hold lifecycle
    - Create `packages/core/src/domain/holds.ts` with `createHold`, `confirmHold`, and `cancelHold`.
    - `createHold`: validate input and local times, check the idempotency key, take the clock instant once, validate the slot (Working_Hours, Time_Off, Holiday, Eligible_Staff, lead time, naming the broken rule), claim all blocks atomically, store the hash of the code, send the code through `EmailPort`, and on email failure release the blocks and return an email-delivery error. The result must exclude the code and token.
    - `confirmHold`: accept only a correct code or a valid Owner_Credential. Handle missing hold or wrong status, `HOLD_EXPIRED` (instant at or after expiry, counter unchanged), `ATTEMPT_LIMIT_REACHED` (even with a correct code), wrong code (counter +1, `UNAUTHORIZED`). On success keep the same blocks without a new claim, invalidate the code, issue a Management_Token returned in that response only, and send one notice without secrets.
    - `cancelHold`: accept the code or Owner_Credential, reject a Management_Token, count wrong codes against the attempt limit, release blocks, and invalidate the code.
    - Lazily mark holds `expired` and release their blocks on read or claim, with no background process.
    - _Requirements: 4.7, 4.8, 4.9, 6.4, 6.6, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.13, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.9, 8.10, 8.11, 8.14, 8.15, 9.2, 9.6, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 11.2, 11.9, 11.10, 17.1, 17.6, 18.4, 18.7, 20.6_

  - [ ]* 6.2 Write property test for hold expiration and confirmation
    - **Property 5: An unconfirmed hold never counts as a booking; an expired hold frees the slot**
    - Add to `packages/core/src/domain/holds.test.ts`. Include the exact-expiry instant and a second confirmation after success.
    - **Validates: Requirements 7.1, 7.9, 8.1, 8.7, 8.10, 10.1, 10.3, 10.4, 10.5, 10.6**

  - [ ] 6.3 Implement direct booking, cancellation, and rescheduling
    - Create `packages/core/src/domain/bookings.ts` with `bookDirect`, `cancelBooking`, and `reschedule`.
    - `bookDirect`: require a valid Owner_Credential, claim atomically, create a `confirmed` Booking, and return the Management_Token once.
    - `cancelBooking`: accept the Management_Token or Owner_Credential, reject a Confirmation_Code without revealing the status, enforce the optional cancellation deadline (accepted when the instant equals the limit), release blocks, invalidate the token, and send one notice.
    - `reschedule`: same credential rules, same slot validation as a new booking, enforce the deadline, claim the new blocks before releasing the old ones (a new block may overlap the booking's own old block), keep id, status, and token, and never return the token.
    - Notice failures are logged with a masked email and do not revert the operation.
    - _Requirements: 4.7, 4.8, 4.9, 9.1, 9.3, 9.5, 11.1, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.12, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 15.10, 17.1, 18.4, 18.5, 18.7, 20.7_

  - [ ]* 6.4 Write property test for cancellation freeing capacity
    - **Property 7: Cancelling frees capacity**
    - Add to `packages/core/src/domain/bookings.test.ts`. Include the already-cancelled and already-expired cases and compare storage snapshots.
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.5, 11.12**

  - [ ]* 6.5 Write property test for the authorization gate
    - **Property 8: Authorization gate accepts exactly the right credential kind**
    - Add to `packages/core/src/domain/authorization.test.ts`.
    - **Validates: Requirements 8.2, 8.3, 8.4, 8.6, 9.2, 9.3, 11.8, 11.9, 11.10, 12.8, 12.9**

- [ ] 7. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Engine facade, architecture checks, and cross-cutting tests
  - [ ] 8.1 Wire the public engine facade
    - Create `packages/core/src/engine.ts` with a `createEngine({ storage, clock, email, ownerCredential })` factory exposing `loadConfig`, `getAvailability`, `createHold`, `confirmHold`, `bookDirect`, `cancel`, and `reschedule`. Each returns `Result<T, BookingError>` and never throws for business outcomes.
    - Map `ClockPort` failures to a `VALIDATION_ERROR` with `details.cause = 'clock_failure'` with no mutation and no machine-clock fallback.
    - Add a small logger that applies the masking rules and never logs secrets, full email, or full name.
    - Export the public API, ports, adapters, and types from `packages/core/src/index.ts`, keeping the existing exports working.
    - _Requirements: 6.7, 16.1, 17.1, 17.6, 18.1, 18.5, 19.5, 19.6, 19.7_

  - [ ] 8.2 Add ESLint architecture checks
    - Update `eslint.config.js` with a block scoped to `packages/core/src/**`: `no-restricted-imports` that denies the AWS SDK, network libraries (`http`, `https`, `net`, `node:http`, `node:https`, `node:net`, `undici`, `axios`, `node-fetch`), and any third-party adapter package, allowing only relative imports and `temporal-polyfill`. Restrict `temporal-polyfill` to `packages/core/src/time/**`.
    - Add `no-restricted-globals` and `no-restricted-properties` to forbid `Date.now`, `new Date()` without arguments, and `fetch` in `packages/core/src/domain/**` and `packages/core/src/engine.ts`.
    - Allow the adapters and tests to opt out where they need standard output or fake clocks.
    - Confirm `npm run lint` passes on the current code.
    - _Requirements: 6.7, 15.11, 16.12, 17.1_

  - [ ]* 8.3 Write an automated test for the architecture rules
    - Add `packages/core/src/architecture.test.ts` that lints in-memory fixture snippets with the ESLint API and asserts that an AWS SDK import, a network import, `Date.now()`, and a `temporal-polyfill` import outside `time/` each produce an error, while a clean snippet produces none.
    - _Requirements: 16.12, 17.1, 15.11_

  - [ ]* 8.4 Write property test for idempotent retries
    - **Property 6: N retries with the same idempotency key yield one booking**
    - Add to `packages/core/src/domain/idempotency.test.ts`. Cover 2 to 100 retries, sequential and `Promise.all` dispatch, payload mismatch, and retention expiry through the fake clock.
    - **Validates: Requirements 7.11, 7.12, 8.15, 9.7, 11.11, 12.11, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.11, 16.5, 16.6**

  - [ ]* 8.5 Write property test for secret and PII non-leakage
    - **Property 9: Secrets and customer PII never leak outside their issuing response**
    - Add to `packages/core/src/domain/secrets.test.ts`. Capture logs and notice emails and check the stored hashes.
    - **Validates: Requirements 7.4, 7.13, 8.8, 8.9, 8.14, 8.16, 8.17, 9.4, 14.12, 18.5, 18.7, 19.4, 19.5, 19.7**

  - [ ]* 8.6 Write property test for nonexistent and ambiguous local times
    - **Property 10: Nonexistent and ambiguous local times are rejected or require disambiguation**
    - Add to `packages/core/src/time/dst-boundaries.test.ts`. Exercise every call site (availability, hold, direct booking, reschedule, dated Working_Hours) and compare storage snapshots before and after each rejection.
    - **Validates: Requirements 15.6, 15.7, 15.9, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8**

  - [ ]* 8.7 Write property test for validation without state mutation
    - **Property 11: Validation rejects without ever mutating state**
    - Add to `packages/core/src/domain/validation.test.ts`. Mutate valid requests with unknown, missing, wrong-type, out-of-range, and invalid customer or key values, and compare full storage snapshots.
    - **Validates: Requirements 1.2, 1.3, 1.6, 5.6, 5.7, 5.9, 6.2, 7.10, 8.13, 9.8, 14.9, 15.3, 19.1, 19.2, 19.3**

  - [ ]* 8.8 Write unit tests for clock and time-zone independence
    - Add `packages/core/src/engine.clock.test.ts`: a fake clock advancing without real waits, a failing clock leaving state unchanged with no fallback, and identical results for lead time, expiry, and deadline when run with `TZ` set to `UTC`, `Europe/Madrid`, and `Pacific/Kiritimati`.
    - _Requirements: 15.10, 17.2, 17.3, 17.4, 17.5, 17.6_

- [ ] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. The Storage_Port contract suite (task 2.2) is required because Requirement 16.11 depends on it.
- Each task references specific requirements for traceability.
- Checkpoints ensure incremental validation.
- Property tests validate the 11 universal correctness properties from the design. Unit tests cover boundaries and examples.
- Implementation language is TypeScript, as used in the design.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5", "2.1", "2.4"] },
    { "id": 3, "tasks": ["2.2", "2.5", "4.1", "4.3", "4.4"] },
    { "id": 4, "tasks": ["2.3", "4.2", "4.5", "5.1"] },
    { "id": 5, "tasks": ["5.2", "5.3", "6.1"] },
    { "id": 6, "tasks": ["6.2", "6.3"] },
    { "id": 7, "tasks": ["6.4", "6.5", "8.1", "8.2"] },
    { "id": 8, "tasks": ["8.3", "8.4", "8.5", "8.6", "8.7", "8.8"] }
  ]
}
```
