# Design Document

## Overview

The booking engine is the domain core of `packages/core`: a pure, port-based TypeScript module with no I/O of its own. It implements ADR 0002's model — every booking is a resource (a `Staff_Member`) with capacity 1 over a time window — specialized to the staff/service model described in `requirements.md`.

The engine resolves one customer-facing idea (“I want this `Service` or `Service_Sequence`, roughly then”) into one or more atomically claimed `Appointment_Block`s on a `Staff_Member`, and walks each block through the state machine `held → confirmed → cancelled` or `held → expired`, following ADR 0004 (hold then confirm) and ADR 0006 (idempotency keys). All instants are stored in UTC with the business IANA zone attached, per ADR 0007; wall-clock time (opening hours, "Tuesday at 10") is a view computed on demand, never the source of truth.

Three ports bound the engine: `StoragePort` (atomic claims and idempotency records), `ClockPort` (the only source of "now"), and `EmailPort` (the only channel to the customer). `packages/core` ships one adapter per port for local use: an in-memory store and a console email writer. No adapter, SDK, or network library is imported by engine code (Requirement 16.12, enforced by an ESLint `no-restricted-imports` rule scoped to `packages/core/src`).

**Out of scope for this spec** (confirmed with the user): classes, tables, deposits, MCP, HTTP, and DynamoDB. The engine is a library; nothing here exposes a network endpoint or a transport-specific schema. Those are later specs that will sit on top of the ports and types defined here.

## Research: choosing the date/time library

ADR 0007 defers the library choice to this spec with the note: _"Use one well-tested time library for zone conversion... The choice (Temporal polyfill or Luxon) is made in the core engine spec and recorded there, because of the 'no new dependency without an ADR' rule."_ `tech.md` repeats the same rule: _"No new dependency without a short ADR in `docs/adr/`... Prefer the standard library."_

This design **selects `temporal-polyfill`** and specifies the content of the ADR that must be added when this spec is implemented (see "Required follow-up ADR" below). No ADR file is created by this document — only `design.md` was requested — but the decision and its justification are recorded here so the follow-up ADR can be written directly from this section.

### Why not wait for native `Temporal`?

Native `Temporal` is real but not yet safe to depend on for this project:

- V8 shipped `Temporal` in Chrome 144 (2026‑01‑13), and Node.js made it enabled-by-default only in **Node 26** ([Node.js 26.0.0 release notes](https://nodejs.org/ja/blog/release/v26.0.0); [Deno 2.7 blog](https://deno.com/blog/v2.7)).
- `.nvmrc` pins Node 22, and `package.json` declares `"engines": { "node": ">=22 <23" }`. `tech.md` pins the Node major to `.nvmrc`. Requiring Node 26 to get native `Temporal` would break the stated engine constraint and `npm run dev`'s "no accounts, nothing special needed" promise for anyone still on Node 22.
- TypeScript already ships ambient types for it (`lib.esnext.temporal.d.ts` is present in this repo's `typescript@6.0.3`), but ambient types do not provide a runtime on Node 22.

So a runtime library is required regardless of which API shape wins; the choice is **which library**, not whether to use the native global.

### `temporal-polyfill` vs Luxon — the facts that matter here

| Dimension                           | `temporal-polyfill`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Luxon                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness on DST gaps             | `Temporal.ZonedDateTime.from(fields, { disambiguation: 'reject' })` throws `RangeError: Ambiguous offset` for a spring-forward gap, verified directly: `2026-03-29T02:30` in `Europe/Madrid` throws under `'reject'`. `'earlier'`/`'later'` give explicit, distinct disambiguation.                                                                                                                                                                                                                                                                                                                                                            | Verified: `DateTime.fromObject({ hour: 2, minute: 30, ... }, { zone: 'Europe/Madrid' })` on the 2026‑03‑29 gap returns `isValid: true` and silently shifts to `03:30:00+02:00`. This is a [known, accepted Luxon issue](https://github.com/moment/luxon/issues/1772): Luxon has no "reject" mode for nonexistent local times — it always resolves them, which is exactly the behavior Requirement 20 forbids. |
| Correctness on DST overlaps         | Same `from(fields, { disambiguation: 'reject' })` throws for the 2026‑10‑25 fall-back overlap; `'earlier'` and `'later'` deterministically pick each of the two instants (verified: both produce valid but distinct `epochMilliseconds`). An explicit offset (e.g. `+01:00`) selects the matching instant directly; an invalid offset (e.g. `+05:00`) throws `RangeError: Invalid TimeZone offset`.                                                                                                                                                                                                                                            | Verified: the same ambiguous local time resolves silently (`isValid: true`) to one of the two offsets with no reject mode and no built-in way to request "the other" occurrence explicitly.                                                                                                                                                                                                                   |
| Slot duration across a clock change | `zonedDateTime.add({ minutes: 60 })` on `2026-03-29T01:30[Europe/Madrid]` advances exactly 3 600 000 ms of real elapsed time (verified), matching Requirement 15.8. `hoursInDay` on the fall-back date correctly reports 25.                                                                                                                                                                                                                                                                                                                                                                                                                   | Luxon's `DateTime.plus({ minutes: 60 })` also operates on the instant and is DST-correct for duration arithmetic; this dimension is not the differentiator.                                                                                                                                                                                                                                                   |
| Runtime support / bundle size       | Polyfill only (native `Temporal` needs Node 26+ or very recent browsers); `temporal-polyfill@1.0.9` unpacked ≈ 1.0 MB, but the shipped ESM entry point is small — advertised and independently reported as **under 20 kB gzipped** ([npm](https://www.npmjs.com/package/temporal-polyfill), [fullcalendar/temporal-polyfill](https://github.com/fullcalendar/temporal-polyfill)) because it is written against the exact `Temporal` surface with no legacy API to carry. It also exposes a tree-shakeable `fns/*` API and a codemod (`temporal-polyfill-codemod`) to drop the polyfill later with zero rewrite risk once Node 26 is the floor. | Pure-JS, `luxon@3.7.2`, unpacked ≈ 4.5 MB (`node_modules` size measured locally); no tree-shakeable function API, and migrating off Luxon later means rewriting every call site by hand, there is no codemod.                                                                                                                                                                                                 |
| Maintenance                         | `temporal-polyfill` (fullcalendar org) released `1.0.9` on 2026‑11‑29 — maintained, and it is the same polyfill lineage endorsed by several Temporal proposal champions. `@js-temporal/polyfill` (the reference implementation, last published 2025‑03‑31 at `0.5.1`) is heavier (≈ 2.98 MB unpacked, pulls in `jsbi`) and effectively in maintenance mode now that the lighter polyfill exists.                                                                                                                                                                                                                                               | Luxon `3.7.2` was published 2025‑09‑05; `@types/luxon` saw a release as recently as 2026‑09‑29, so the project is still active, but [maintainers themselves document](https://github.com/moment/luxon/blob/master/docs/validity.md) its validity model as calendar-overflow-only — it does not treat clock-change gaps as invalid by design, which is a structural limitation, not a bug that will be fixed.  |
| API shape vs. future-proofing       | `Temporal.ZonedDateTime`/`Instant`/`PlainDateTime` map directly onto this spec's `Local_DateTime`, `Nonexistent_Local_Time`, and `Ambiguous_Local_Time` glossary terms. Adopting the `Temporal` _shape_ now (via the polyfill) means the eventual move to native `Temporal` on Node 26 is a dependency swap, not a redesign — the `temporal-polyfill-codemod` tool exists for exactly this migration.                                                                                                                                                                                                                                          | Luxon's `DateTime`/`Zone` model would need a translation layer if the project ever moves to native `Temporal`, since the two object models (mutable offset tracking vs. immutable `ZonedDateTime`) do not line up one-to-one.                                                                                                                                                                                 |
| Testability with fast-check         | `Temporal` objects are immutable value objects with structural `toString()`/`equals()`, which makes them trivial to use inside fast-check arbitraries and to assert equality on (no hidden internal mutable state to worry about across shrinking).                                                                                                                                                                                                                                                                                                                                                                                            | Luxon `DateTime` is also effectively immutable and workable with fast-check, but see the correctness row above — the generator for "all valid local times" cannot simply rely on Luxon's own validity flag, since it is `true` for inputs this spec must reject.                                                                                                                                              |

**Decision: `temporal-polyfill`.** The deciding factor is Requirement 20 (`LOCAL_TIME_NONEXISTENT` / `LOCAL_TIME_AMBIGUOUS`): the engine must _detect and reject_ exactly the inputs that Luxon is documented to silently resolve. Building that detection by hand on top of Luxon (e.g., reformatting and comparing offsets before/after) would duplicate logic that `temporal-polyfill`'s `disambiguation: 'reject'` already provides as a first-class, tested option. The bundle-size and migration-path advantages are secondary but reinforce the choice.

### Required follow-up ADR

Per `tech.md`'s "no new dependency without a short ADR" rule, implementing this spec must add `docs/adr/0011-temporal-polyfill-for-time-handling.md` (numbering continues from the existing ADR 0010) with:

- **Status**: Accepted.
- **Context**: ADR 0007 deferred the library choice to the core engine spec; Requirement 20 needs explicit rejection of nonexistent/ambiguous local times.
- **Decision**: Use `temporal-polyfill` (not `@js-temporal/polyfill`, not Luxon) as the sole date/time library in `packages/core`, accessed only through a small internal `time/` module so the dependency can be swapped for native `Temporal` later with the project's own codemod.
- **Consequences**: One new pinned dependency (`temporal-polyfill`, exact version, per `.npmrc`'s `save-exact=true`); revisit when the project's minimum Node version reaches 26 and native `Temporal` is available without a polyfill.

This design proceeds as if that ADR exists, since the user asked only for `design.md` in this pass.

## Architecture

```mermaid
flowchart TB
    subgraph core["packages/core (this spec)"]
        direction TB
        API["Booking_Engine API\n(createHold, confirmHold, bookDirect,\ncancel, reschedule, getAvailability,\nloadConfig)"]
        DOM["Domain logic\navailability · claims · state machine\nidempotency · validation"]
        TIME["time/ module\n(temporal-polyfill wrapper)"]
        PORTS["Ports (interfaces only)\nStoragePort · ClockPort · EmailPort"]
        API --> DOM
        DOM --> TIME
        DOM --> PORTS
    end
    subgraph adapters["Local adapters (this spec)"]
        MEM["MemoryStorageAdapter"]
        CONSOLE["ConsoleEmailAdapter"]
    end
    subgraph future["Other packages (future specs, not built here)"]
        DDB["storage-dynamodb adapter"]
        SES["SES email adapter"]
        MCP["packages/mcp"]
        HTTPAPI["packages/api"]
    end
    PORTS -.implements.-> MEM
    PORTS -.implements.-> CONSOLE
    PORTS -.implements.-> DDB
    PORTS -.implements.-> SES
    MCP --> API
    HTTPAPI --> API
```

Engine code depends only on the port interfaces and the `time/` wrapper. Adapters depend on the engine's port types, never the reverse (dependency points inward, consistent with `structure.md`'s ports-and-adapters rule). Wiring (which adapter implements which port) is out of scope here — it belongs to the future `bookbone.config.ts` loader.

### Module layout inside `packages/core/src`

```
packages/core/src/
  index.ts                 public exports (unchanged entry point)
  errors.ts                BookingError discriminated union + codes (Req 19.6)
  time/
    index.ts                thin wrapper around temporal-polyfill: toInstant,
                             toZoned, isNonexistentLocal, isAmbiguousLocal,
                             disambiguate, formatIso, parseIso
  ports/
    storage.ts              StoragePort interface + value types
    clock.ts                ClockPort interface
    email.ts                EmailPort interface
  domain/
    catalog.ts               Service / StaffMember / config validation (Req 1, 5, 6, 8.12-13, 14.10)
    availability.ts           slot calculation (Req 2, 3, 4, 5, 6, 15)
    holds.ts                  createHold, confirmHold, cancelHold (Req 7, 8, 10, 11)
    bookings.ts                bookDirect, cancelBooking, reschedule (Req 9, 11, 12)
    idempotency.ts              key/payload digesting + replay logic (Req 14)
    secrets.ts                   code/token generation, hashing, constant-time compare (Req 7.13, 8.8, 8.14-17)
  adapters/
    memory-storage.ts        MemoryStorageAdapter (Req 16)
    console-email.ts         ConsoleEmailAdapter (Req 18)
  test/
    arbitraries/              shared fast-check generators (zones, services, schedules, instants)
    storage-contract.ts        adapter-parameterized Storage_Port contract suite (Req 16.11)
```

This matches `structure.md` (`packages/core/ engine, domain types, ports`) and keeps each `*.ts` paired with a `*.test.ts` next to it.

## Components and Interfaces

### Ports

```typescript
// ports/clock.ts
export interface ClockPort {
  /** UTC instant, millisecond precision. Throws ClockFailureError if unavailable. */
  now(): Promise<Instant>; // Instant = branded ISO-8601 string, see Data Models
}

// ports/email.ts
export interface EmailMessage {
  readonly to: string; // customer email, full form — the port sees the real address
  readonly subject: string;
  readonly body: string;
}

export interface EmailPort {
  /** Resolves even on failure; never throws for a delivery failure. */
  send(message: EmailMessage): Promise<EmailResult>;
}

export type EmailResult =
  { readonly delivered: true } | { readonly delivered: false; readonly reason: string };

// ports/storage.ts
export interface AppointmentBlockClaim {
  readonly staffMemberId: StaffMemberId;
  readonly start: Instant;
  readonly end: Instant; // exclusive
  readonly holdOrBookingId: HoldId | BookingId;
}

export interface StoragePort {
  /** All-or-nothing: registers every block or none. Rejects with CONFLICT naming the first failing block. */
  claim(blocks: readonly AppointmentBlockClaim[]): Promise<ClaimResult>;

  /** Releasing an already-free block is a no-op, never an error. */
  release(blockRefs: readonly BlockRef[]): Promise<void>;

  getHold(id: HoldId): Promise<Hold | undefined>;
  putHold(hold: Hold): Promise<void>;

  getBooking(id: BookingId): Promise<Booking | undefined>;
  putBooking(booking: Booking): Promise<void>;

  /** Active blocks only (confirmed bookings + non-expired holds) for overlap checks. */
  listActiveBlocks(
    staffMemberId: StaffMemberId,
    window: { start: Instant; end: Instant },
  ): Promise<AppointmentBlockClaim[]>;

  getConfig(): Promise<EngineConfig | undefined>;
  putConfig(config: EngineConfig): Promise<void>; // atomic swap; caller validates before calling

  /** Atomic store-if-absent. Returns the stored (possibly pre-existing) record. */
  putIdempotencyRecordIfAbsent(record: IdempotencyRecord): Promise<IdempotencyRecord>;
  getIdempotencyRecord(key: IdempotencyKey): Promise<IdempotencyRecord | undefined>;

  incrementFailedAttempts(holdId: HoldId): Promise<number>; // atomic +1, returns new count
}

export type ClaimResult =
  { readonly ok: true } | { readonly ok: false; readonly conflictingBlock: AppointmentBlockClaim };
```

`listActiveBlocks` is how `holds.ts`/`bookings.ts`/`availability.ts` get a consistent view of what is occupied; an "active" block is a confirmed `Booking` or a `Hold` with status `held` whose expiration (evaluated against the `ClockPort` instant passed in by the caller) is still in the future (Requirement 10.2: evaluated lazily, no background process — the port itself does not run timers).

### Availability algorithm

```mermaid
flowchart TD
    A[getAvailability request] --> B{Service / Sequence exists?\nstaff filter valid?\ninterval valid & <= 31 days?}
    B -- no --> E1[return typed error, no slots]
    B -- yes --> C[Resolve Local_DateTime bounds\nvia time/ reject gap/ambiguous]
    C -- rejected --> E1
    C -- ok --> D[For each day in interval,\nfor each eligible staff member:\nexpand Working_Hours to UTC instants]
    D --> F[Generate candidate starts\nstep = engine-configured slot granularity]
    F --> G{start + Duration <= working-hours end?\nstart >= now + Minimum_Lead_Time?\nnot in Time_Off / Holiday?}
    G -- no --> H[drop candidate]
    G -- yes --> I{Appointment_Block overlaps\nan active block for this staff?}
    I -- yes --> H
    I -- no --> J[For sequences: repeat for next\nService chained at prior end,\nsame or different eligible staff]
    J --> K[keep candidate Slot]
    H --> F
    K --> L[return Slots, sorted by start then staff id]
```

Availability is a pure read: it calls `listActiveBlocks` and `getConfig` but never `claim`, `putHold`, `putBooking`, or `putIdempotencyRecordIfAbsent` (Requirement 2.8). For a `Service_Sequence`, each staff assignment is tried independently per service (Requirement 4.3) and, in addition, if one staff member is eligible for every service in the sequence and has no conflicts across the whole chained block, that single-staff option is added to the result set (Requirement 4.5).

### Hold → Confirm → Book flow

```mermaid
sequenceDiagram
    actor Agent
    participant Engine as Booking_Engine
    participant Storage as StoragePort
    participant Clock as ClockPort
    participant Email as EmailPort
    actor Customer

    Agent->>Engine: createHold(sequence, start, staff, customer, idemKey)
    Engine->>Storage: getIdempotencyRecord(idemKey)
    alt key already used, same payload
        Storage-->>Engine: stored result
        Engine-->>Agent: stored Hold summary (no code, no token)
    else unseen key
        Engine->>Clock: now()
        Engine->>Engine: validate slot (hours/time off/holiday/eligible staff/lead time)
        Engine->>Storage: claim(blocks for sequence)
        alt claim fails
            Storage-->>Engine: conflict
            Engine-->>Agent: SLOT_UNAVAILABLE
        else claim ok
            Engine->>Engine: generate Confirmation_Code, hash it
            Engine->>Storage: putHold(status=held, expiresAt=now+Hold_Duration, codeHash)
            Engine->>Email: send(code message)
            alt send fails
                Email-->>Engine: delivered=false
                Engine->>Storage: release(blocks)
                Engine-->>Agent: EMAIL_DELIVERY_FAILED
            else send ok
                Engine->>Storage: putIdempotencyRecordIfAbsent(result)
                Engine-->>Agent: Hold{id, expiresAt, status=held}
            end
        end
    end
    Customer->>Agent: reads code from email
    Agent->>Engine: confirmHold(holdId, code | ownerCredential)
    Engine->>Clock: now()
    Engine->>Storage: getHold(holdId)
    alt hold missing or not held
        Engine-->>Agent: NOT_CONFIRMABLE
    else now >= expiresAt
        Engine-->>Agent: HOLD_EXPIRED
    else attempts >= Max_Confirmation_Attempts
        Engine-->>Agent: ATTEMPT_LIMIT_REACHED
    else code wrong and credential invalid
        Engine->>Storage: incrementFailedAttempts(holdId)
        Engine-->>Agent: UNAUTHORIZED
    else code correct or owner credential valid
        Engine->>Engine: generate Management_Token (CSPRNG, >=128 bits), hash it
        Engine->>Storage: putBooking(status=confirmed, same block, tokenHash)
        Engine->>Storage: putHold(status=confirmed)
        Engine->>Email: send(confirmation notice, no secrets)
        Engine-->>Agent: Booking{id, status=confirmed, managementToken}
    end
```

`Hold` and `Booking` are modeled as two records sharing a correlation id so that "the Hold becomes the Booking" (Requirement 8.10: same `Appointment_Block`, no new claim) is implemented as a status/field update on the same claimed block rather than a second claim.

### Reschedule flow (atomic swap)

```mermaid
sequenceDiagram
    participant Engine as Booking_Engine
    participant Storage as StoragePort
    Engine->>Storage: getBooking(id)
    Engine->>Engine: validate new start (same rules as new booking;\nexclude this booking's own current block from overlap check)
    Engine->>Storage: claim(new blocks)
    alt claim fails
        Storage-->>Engine: conflict
        Engine-->>Engine: booking fully unchanged, return SLOT_UNAVAILABLE
    else claim ok
        Engine->>Storage: release(old blocks)
        Engine->>Storage: putBooking(new start/staff, same id/status/tokenHash)
        Engine-->>Engine: return new start/staff, no token in response
    end
```

Claiming the new block _before_ releasing the old one means a failed claim never leaves the booking without any active block, and the old block stays protective collateral until the new one is secured. The one instant where both blocks are simultaneously registered is invisible to other callers because `listActiveBlocks`/`claim` only care about _overlap_, and this booking's own two blocks never overlap each other in a way that matters to other customers (Requirement 12.1).

### Error codes

```typescript
// errors.ts
export type BookingErrorCode =
  | 'SLOT_UNAVAILABLE'
  | 'HOLD_EXPIRED'
  | 'INSUFFICIENT_LEAD_TIME'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'ATTEMPT_LIMIT_REACHED'
  | 'DEADLINE_PASSED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR'
  | 'LOCAL_TIME_NONEXISTENT'
  | 'LOCAL_TIME_AMBIGUOUS';

export interface BookingError {
  readonly code: BookingErrorCode; // stable, Requirement 19.6
  readonly message: string; // human-readable, may change
  readonly details?: Readonly<Record<string, unknown>>; // e.g. field name, received value, offsets
}
```

Every domain function returns `Result<T, BookingError>` (a small local `ok`/`err` union, no external Result library — `tech.md` says prefer the standard library) rather than throwing, so callers (future MCP/API layers) get structured errors by construction.

## Data Models

```typescript
// Branded primitives keep ids/instants from being mixed up at compile time.
type Brand<T, B extends string> = T & { readonly __brand: B };
export type Instant = Brand<string, 'Instant'>; // ISO 8601 with explicit UTC offset, e.g. "2026-03-29T01:30:00Z"
export type IanaZone = Brand<string, 'IanaZone'>; // e.g. "Europe/Madrid"
export type ServiceId = Brand<string, 'ServiceId'>;
export type StaffMemberId = Brand<string, 'StaffMemberId'>;
export type HoldId = Brand<string, 'HoldId'>;
export type BookingId = Brand<string, 'BookingId'>;
export type IdempotencyKey = Brand<string, 'IdempotencyKey'>;

export interface Service {
  readonly id: ServiceId; // 1-64 chars, unique
  readonly durationMinutes: number; // integer, 1-1440
  readonly bufferMinutes: number; // integer, 0-1440
  readonly eligibleStaff: readonly StaffMemberId[]; // 1-100, no duplicates
}

export interface StaffMember {
  readonly id: StaffMemberId; // 1-64 chars, unique
  readonly capacity: 1; // always 1 (ADR 0002)
  readonly workingHours: readonly WorkingHoursRule[];
  readonly timeOff: readonly TimeOffRange[];
}

export interface WorkingHoursRule {
  readonly dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6; // or a specific local date, see 20.8
  readonly startLocalTime: string; // "HH:mm", interpreted in Business_Time_Zone
  readonly endLocalTime: string; // strictly after startLocalTime
}

export interface TimeOffRange {
  readonly startDate: string;
  readonly endDate: string;
} // local dates, inclusive

export interface Holiday {
  readonly date: string;
} // local date

export interface EngineConfig {
  readonly businessTimeZone: IanaZone;
  readonly services: readonly Service[];
  readonly staff: readonly StaffMember[];
  readonly holidays: readonly Holiday[];
  readonly minimumLeadTimeMinutes: number; // 0-525600
  readonly holdDurationMinutes: number; // 1-1440
  readonly maxConfirmationAttempts: number; // 1-100, default 5
  readonly cancellationDeadlineMinutes?: number; // 0-525600, optional
  readonly idempotencyKeyRetentionMinutes: number; // 1-10080
}

export type BookingStatus = 'held' | 'confirmed' | 'cancelled' | 'expired';

export interface AppointmentBlock {
  readonly staffMemberId: StaffMemberId;
  readonly start: Instant;
  readonly end: Instant;
}

export interface Hold {
  readonly id: HoldId;
  readonly serviceSequence: readonly ServiceId[];
  readonly blocks: readonly AppointmentBlock[];
  readonly customer: Customer;
  readonly status: BookingStatus; // 'held' | 'confirmed' | 'cancelled' | 'expired'
  readonly createdAt: Instant;
  readonly expiresAt: Instant;
  readonly confirmationCodeHash: string; // non-reversible derived value
  readonly failedAttempts: number;
}

export interface Booking {
  readonly id: BookingId;
  readonly serviceSequence: readonly ServiceId[];
  readonly blocks: readonly AppointmentBlock[];
  readonly customer: Customer;
  readonly status: BookingStatus; // 'confirmed' | 'cancelled'
  readonly managementTokenHash: string; // non-reversible derived value
}

export interface Customer {
  readonly name: string;
  readonly email: string;
} // 1-100 / 3-254 chars

export interface IdempotencyRecord {
  readonly key: IdempotencyKey;
  readonly payloadDigest: string; // hash of the normalized request payload
  readonly result: unknown; // stored success or BookingError, secrets stripped
  readonly tokenAlreadyIssued: boolean;
  readonly storedAt: Instant;
}
```

Secrets (`Confirmation_Code`, `Management_Token`, `Owner_Credential`) never appear as fields on `Hold`/`Booking`/`IdempotencyRecord` — only their hashes do. The plaintext exists transiently inside `secrets.ts` and the single response object that returns it.

```mermaid
erDiagram
    SERVICE ||--o{ STAFF_MEMBER : "eligibleStaff"
    STAFF_MEMBER ||--o{ APPOINTMENT_BLOCK : "occupies"
    HOLD ||--|{ APPOINTMENT_BLOCK : "claims"
    BOOKING ||--|{ APPOINTMENT_BLOCK : "claims"
    HOLD ||--o| BOOKING : "becomes, same correlation id"
    HOLD }o--|| CUSTOMER : "for"
    BOOKING }o--|| CUSTOMER : "for"
```

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

The prework analysis above classified each acceptance criterion and, where multiple criteria described the same universal behavior, merged them into one property to avoid redundant tests. The properties below are the result of that reflection. Every property is implemented with `fast-check`, pinned at `4.11.0` in this repo's `package.json`, with a minimum of 100 iterations (`numRuns: 100`), and tagged in the test source with:

**Feature: booking-engine-core, Property {number}: {property title}**

Shared arbitraries (IANA zones with DST, services, staff schedules, instants) live in `packages/core/src/test/arbitraries/` per `testing.md`, and are reused by all the tests below rather than redefined per file.

### Property 1: No overlap per resource

_For all_ `Staff_Member` and _for all_ instants `t`, the set of active `Appointment_Block`s (confirmed `Booking`s plus non-expired `Hold`s) belonging to that staff member that contain `t` has size at most 1. Equivalently: _for any_ two active blocks of the same staff member, either they are identical or they do not overlap, where overlap means `a.start < b.end && b.start < a.end` (contiguous blocks, where one's end equals the other's start, do not overlap).

**Validates: Requirements 2.3, 2.4, 3.2, 3.3, 7.5, 7.9, 10.4, 13.1, 13.2, 13.6**

- **Test file**: `packages/core/src/domain/availability.test.ts` (and `claims.test.ts` for the write path)
- **Arbitraries**: a random `StaffMember`, a list of 0-20 existing active blocks (random non-overlapping `[start, end)` pairs generated by construction), and a candidate new block (sometimes overlapping one of the existing blocks, sometimes not, including exact-touch boundary cases).
- **Assertion**: `claim([candidate])` succeeds if and only if the candidate does not overlap any existing active block under the strict-inequality definition above; after any successful or rejected claim, re-reading `listActiveBlocks` shows no two blocks for that staff member overlapping.

### Property 2: A single winner with concurrent claims (atomic, all-or-nothing)

_For all_ sets of 2 to 10 concurrent claim requests against the same `Staff_Member`, where at least two requests share an overlapping `Appointment_Block`, _and for all_ multi-block claims of 1 to 100 blocks (as used by `Service_Sequence` holds, direct bookings, and reschedule), running the requests through `Promise.all` against the `MemoryStorageAdapter` resolves exactly one of the mutually-overlapping requests as successful; every other request is rejected with a conflict, and no rejected request leaves any of its blocks registered. For a single multi-block claim, either every block in it is registered or none are, and the number of registered blocks after a failed claim equals the number before it.

**Validates: Requirements 4.7, 4.8, 4.9, 12.1, 12.2, 13.3, 13.4, 13.5, 16.2, 16.3, 16.10**

- **Test file**: `packages/core/src/adapters/memory-storage.test.ts`
- **Arbitraries**: `fc.array` of 2-10 claim requests over a shared small pool of staff members and overlapping time windows; separately, `fc.array` of 1-100 `AppointmentBlockClaim` for the multi-block case, with a boolean flag forcing one block to collide with a pre-existing block.
- **Assertion**: after `Promise.all(requests.map(r => storage.claim(r)))`, `results.filter(r => r.ok).length === 1` among the mutually-overlapping group; `listActiveBlocks` afterward contains exactly the winning claim's blocks from that group (plus any non-conflicting ones); for the multi-block case, a forced single-block failure leaves the pre-claim block count unchanged.

### Property 3: Local-time round trip across DST

_For all_ valid UTC instants and valid IANA zones with DST, converting the instant to local wall-clock time in that zone and back to UTC produces the original instant. _For all_ `Local_DateTime` values that exist exactly once in a given IANA zone (i.e., excluding spring-forward gaps and fall-back overlaps), converting local-to-UTC-to-local produces the original local value.

**Validates: Requirements 15.4, 15.5, 20.11**

- **Test file**: `packages/core/src/time/index.test.ts`
- **Arbitraries**: `fc.constantFrom('Europe/Madrid', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Chatham', ...)` (zones with DST, per `testing.md`'s named examples, plus `Australia/Lord_Howe`'s unusual 30-minute DST shift as an extra edge), crossed with `fc.date`-derived instants spanning several years so some fall near transitions and some do not, filtered to exclude exact gap/overlap local times (those are Property 5's territory, tested below).
- **Assertion**: `toZoned(zone, toInstant(zone, local)) equals local` and `toInstant(zone, toZoned(zone, instant)) equals instant`, using `temporal-polyfill`'s `ZonedDateTime`/`Instant` equality.

### Property 4: Slot duration across clock changes

_For all_ `Service` durations (1-1440 minutes) and _for all_ `Slot` starts chosen on a date containing a DST transition in the business's IANA zone, the `Slot`'s end instant minus its start instant equals the `Service` duration in real elapsed seconds (`duration * 60`), regardless of whether a +1 hour or −1 hour local clock change falls inside the slot.

**Validates: Requirements 3.1, 15.8**

- **Test file**: `packages/core/src/domain/availability.test.ts`
- **Arbitraries**: DST-zone/date pairs taken from a small curated table of known transition dates (spring-forward and fall-back) for the zones above, crossed with `fc.integer({ min: 1, max: 1440 })` for duration and a start time local to that date that places the transition inside, at the edge of, or outside the slot.
- **Assertion**: `(end.epochMilliseconds - start.epochMilliseconds) / 1000 === duration * 60` always, even when the same slot's local start-hour and local end-hour differ by more or less than `duration` minutes because of the transition.

### Property 5: An unconfirmed hold never counts as a booking; an expired hold frees the slot

_For all_ `Hold`s with status `held`, _for all_ instants `t`: while `t` is earlier than the hold's expiration, the hold's blocks are excluded from availability and from confirmed-booking listings/counts, and overlap exactly as a confirmed booking would for the purpose of Property 1; once `t` is greater than or equal to the expiration, the hold's status (observed at the next read or claim) is `expired`, its blocks are released and immediately claimable by a new request, it is excluded from confirmed-booking listings, and any attempt to confirm it is rejected with `HOLD_EXPIRED` leaving it `expired` and creating no `Booking`. Confirming a `held`, non-expired hold with a correct `Confirmation_Code` or valid `Owner_Credential` transitions it to `confirmed`, preserving the same `Appointment_Block` with no new claim, and that transition happens at most once (a second confirmation attempt on an already-`confirmed` hold is rejected).

**Validates: Requirements 7.1, 7.9, 8.1, 8.7, 8.10, 10.1, 10.3, 10.4, 10.5, 10.6**

- **Test file**: `packages/core/src/domain/holds.test.ts`
- **Arbitraries**: a random hold-creation request, a random `holdDurationMinutes`, and a random offset (negative, zero, or positive, including exactly zero) added to the expiration instant to produce the `now` passed through the fake `ClockPort`; a second independent boolean for "attempt a second confirmation after the first succeeded".
- **Assertion**: `now < expiresAt` implies the block is active and excluded from new availability and present when querying held holds but absent from confirmed-booking listings; `now >= expiresAt` implies status reads as `expired`, `listActiveBlocks` no longer includes its block, a fresh claim on the same block succeeds, and `confirmHold` returns `HOLD_EXPIRED`; confirming once when `now < expiresAt` with the right credential yields `confirmed` with the identical `blocks` array (by value) as the hold had; confirming a second time after that always fails without changing status.

### Property 6: N retries with the same idempotency key yield one booking

_For all_ mutation requests (create hold, confirm, direct book, cancel, reschedule) and _for all_ counts of 2 to 100 retries issued with the same `Idempotency_Key` and the same payload — sequentially or concurrently via `Promise.all` — exactly one underlying execution happens (exactly one `Hold`/`Booking` is created or exactly one state transition occurs), and every retry receives the same stored result, except that a `Management_Token` (or `Confirmation_Code`-granting effect) is present only in the response of the execution that first produced it. _For all_ requests that reuse a stored key with a **different** payload, the request is rejected with `IDEMPOTENCY_KEY_CONFLICT` and the originally stored result is unchanged. _For all_ keys whose configured retention period has elapsed (simulated by advancing the fake `ClockPort`), a repeated key is treated as unseen and executes again.

**Validates: Requirements 7.11, 7.12, 8.15, 9.7, 11.11, 12.11, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.11, 16.5, 16.6**

- **Test file**: `packages/core/src/domain/idempotency.test.ts`
- **Arbitraries**: a random mutation request builder (one of the five operations), `fc.integer({ min: 2, max: 100 })` retries, a boolean for sequential vs. `Promise.all` concurrent dispatch, an optional payload mutation to trigger the conflict branch, and an optional clock advance beyond `idempotencyKeyRetentionMinutes` to trigger the expiry branch.
- **Assertion**: after N retries with the same key and payload, `storage` holds exactly one `Hold`/`Booking` for that logical request, and `results.every(r => r.body === results[0].body)` while only `results[0]` (or, for concurrent dispatch, exactly one of the results) carries a non-redacted secret field; a differing payload yields `IDEMPOTENCY_KEY_CONFLICT` on every retry after the first and never mutates the stored record; after the simulated retention expiry, the next call with the same key executes a fresh operation (a second `Hold`/`Booking` id is produced).

### Property 7: Cancelling frees capacity

_For all_ `Booking`s with status `confirmed` and _for all_ `Hold`s with status `held`, cancelling with a valid credential (the `Management_Token`/`Confirmation_Code` of that entity, or a valid `Owner_Credential`) before any applicable deadline changes its status to `cancelled`, releases its blocks so they are immediately claimable and immediately visible as free in the next availability query, and invalidates its secret (`Management_Token` or `Confirmation_Code`) so that any later use of that secret is rejected naming the current status. _For all_ entities already `cancelled` or `expired`, a repeated cancellation attempt is rejected naming the current status and leaves storage completely unchanged (no block released twice, no status change, no secret re-invalidated).

**Validates: Requirements 11.1, 11.2, 11.3, 11.5, 11.12**

- **Test file**: `packages/core/src/domain/bookings.test.ts` and `holds.test.ts`
- **Arbitraries**: a random confirmed `Booking` or held `Hold`, a credential that is sometimes correct and sometimes not, and a boolean for "already cancelled/expired before this call".
- **Assertion**: on success, `listActiveBlocks` for that staff member no longer contains the entity's blocks, a subsequent `getAvailability` call covering that window includes a slot matching the freed block, and re-using the now-invalidated secret on a later call returns an error whose message states the current (`cancelled`) status; when the entity started already `cancelled`/`expired`, the storage snapshot (serialized) before and after the call is identical and the error names that status.

### Property 8: Authorization gate accepts exactly the right credential kind

_For all_ confirmation, cancellation, and reschedule requests, and _for all_ combinations of (entity status, presented `Confirmation_Code` correctness, presented `Management_Token` correctness, presented `Owner_Credential` validity, which credential kind is accepted for that operation), the request succeeds if and only if a credential of the kind that operation accepts is correct/valid, or a valid `Owner_Credential` is presented — never on any other combination. Confirmation and hold-cancellation accept a `Confirmation_Code` or `Owner_Credential` only; booking-cancellation and reschedule accept a `Management_Token` or `Owner_Credential` only and reject a `Confirmation_Code` even if it happens to be well-formed. An incorrect (but well-formed) `Confirmation_Code` on confirmation or hold-cancellation increments the entity's failed-attempts counter by exactly 1 and, once that counter reaches `Max_Confirmation_Attempts`, every subsequent attempt is rejected regardless of correctness.

**Validates: Requirements 8.2, 8.3, 8.4, 8.6, 9.2, 9.3, 11.8, 11.9, 11.10, 12.8, 12.9**

- **Test file**: `packages/core/src/domain/authorization.test.ts`
- **Arbitraries**: `fc.record` combining `{ operation: 'confirm' | 'cancelHold' | 'cancelBooking' | 'reschedule', codeCorrect: boolean, tokenCorrect: boolean, ownerValid: boolean, presentedKind: 'code' | 'token' | 'owner' | 'none' }`, plus `fc.integer({ min: 0, max: 10 })` pre-existing failed attempts and a configured `maxConfirmationAttempts` (1-100).
- **Assertion**: success iff (`operation` accepts `presentedKind` and the corresponding correctness flag is true) or (`presentedKind === 'owner'` and `ownerValid`); on failure with `presentedKind === 'code'` and `operation` in `{confirm, cancelHold}`, the stored failed-attempts count increases by exactly 1 unless it was already `>= maxConfirmationAttempts`, in which case it stays the same and the error is `ATTEMPT_LIMIT_REACHED` instead of `UNAUTHORIZED`.

### Property 9: Secrets and customer PII never leak outside their issuing response

_For all_ successful operations that generate a `Confirmation_Code` or `Management_Token`, and _for all_ subsequent reads of that same entity (query, listing, confirmation result, cancellation result, reschedule result, idempotent retry, log output, or the stored `IdempotencyRecord`), the plaintext secret appears **only** in the single response object that first issued it; the stored representation of the secret is a non-reversible derived value (its stored form is never equal to the plaintext, has a fixed hash-shaped format, and the plaintext cannot be recovered by any inverse of the stored transformation); and every log record and every notice email body (for confirm/cancel/reschedule) excludes the `Confirmation_Code`, the `Management_Token`, the `Owner_Credential`, the customer's full email, and the customer's full name, substituting a masked email (at most 2 visible local-part characters plus the full domain) where an email must be referenced.

**Validates: Requirements 7.4, 7.13, 8.8, 8.9, 8.14, 8.16, 8.17, 9.4, 14.12, 18.5, 18.7, 19.4, 19.5, 19.7**

- **Test file**: `packages/core/src/domain/secrets.test.ts`
- **Arbitraries**: a random successful hold-creation-then-confirmation sequence, a random customer `{ name, email }`, a random forced `EmailPort` failure for the notice step, and a list of follow-up calls (`getHold`, `getBooking`, `cancelBooking`, `confirmHold` retry, idempotent replay) performed after the secret was issued.
- **Assertion**: `JSON.stringify(response)` for every follow-up call never contains the plaintext code or token string; `storedRecord.confirmationCodeHash !== plainCode && storedRecord.managementTokenHash !== plainToken` and both have the expected fixed-length hash format; the captured log entries and the captured notice-email body never contain the plaintext secrets, the full customer email, or the full customer name, and the masked email in the log matches the `^.{0,2}\*{3,}@` + real-domain pattern; the `Management_Token`'s underlying random source is sampled and asserted to have at least 16 bytes (128 bits) of entropy before encoding.

### Property 10: Nonexistent and ambiguous local times are rejected or require disambiguation

_For all_ `Local_DateTime` inputs to any public operation (availability bounds, hold/booking start, reschedule start, or a dated `Working_Hours`/`Time_Off`/`Holiday` configuration entry) that fall inside a spring-forward gap of the business's IANA zone, the operation is rejected with `LOCAL_TIME_NONEXISTENT` naming the field and the received value, and no data is stored. _For all_ `Local_DateTime` inputs that fall inside a fall-back overlap: without an explicit UTC offset, the operation is rejected with `LOCAL_TIME_AMBIGUOUS` naming the field, the value, and both valid UTC offsets; with an explicit offset equal to one of the two valid offsets, the operation succeeds and converts to the UTC instant matching that offset exactly; with an explicit offset equal to neither, the operation is rejected with a validation error naming the field, the received offset, and the valid offsets. In every rejection case, the state of the `StoragePort` before and after the call is identical.

**Validates: Requirements 15.6, 15.7, 15.9, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8**

- **Test file**: `packages/core/src/time/dst-boundaries.test.ts`
- **Arbitraries**: a curated table of known spring-forward and fall-back transition instants for the DST zones listed in Property 3, crossed with `fc.constantFrom('availability', 'createHold', 'bookDirect', 'reschedule', 'workingHoursEntry')` for the call site and, for the overlap case, `fc.constantFrom(offsetA, offsetB, 'none', invalidOffset)`.
- **Assertion**: gap inputs always yield `LOCAL_TIME_NONEXISTENT`; overlap inputs with no offset always yield `LOCAL_TIME_AMBIGUOUS` whose `details.validOffsets` contains exactly `[offsetA, offsetB]`; overlap inputs with `offsetA`/`offsetB` succeed and `result.instant` equals the UTC instant computed independently via `temporal-polyfill`'s `disambiguation: 'earlier' | 'later'`; overlap inputs with `invalidOffset` yield a `VALIDATION_ERROR` naming that offset; a snapshot of the storage state taken before the call equals a snapshot taken after, for every rejection branch.

### Property 11: Validation rejects without ever mutating state

_For all_ public operations and _for all_ malformed inputs — an unknown field, a missing required field, a field of the wrong type, a field out of its documented range, an invalid `Idempotency_Key` (missing, empty, or over 128 characters), or invalid customer data (empty/over-length name, malformed/over-length email) — the operation is rejected with a `VALIDATION_ERROR` naming the invalid field(s) (up to 50), and the complete storage state (configuration, holds, bookings, idempotency records) before the call is identical to the state after the call.

**Validates: Requirements 1.2, 1.3, 1.6, 5.6, 5.7, 5.9, 6.2, 7.10, 8.13, 9.8, 14.9, 15.3, 19.1, 19.2, 19.3**

- **Test file**: `packages/core/src/domain/validation.test.ts`
- **Arbitraries**: a valid request for a randomly chosen operation, mutated by one of: injecting an extra unknown key, deleting a required key, replacing a field's value with a wrong-type value, replacing a numeric field with an out-of-range value, or corrupting the customer name/email/idempotency key per the rules above.
- **Assertion**: the call returns `VALIDATION_ERROR` with `details.invalidFields` containing the mutated field name(s); a full snapshot of every storage collection taken immediately before the call deep-equals a snapshot taken immediately after.

Properties not listed above but noted in the prework as `no` or `edge-case` (for example, UI/doc-level rules in Requirement 8/16 about which methods the `StoragePort` interface exposes, or the "no `Date.now()` in core" architectural rule) are enforced by TypeScript's type system, the ESLint import-boundary rule, and targeted example-based/unit tests — not by property tests — per the design's Testing Strategy below.

## Error Handling

- **Discriminated result, no throwing across the public API.** Every exported `Booking_Engine` function returns `Result<T, BookingError>` (`{ ok: true, value: T } | { ok: false, error: BookingError }`). Internal helpers may throw for truly unexpected states (e.g. a corrupted stored record), but the public surface never does, so callers (future MCP/HTTP layers) do not need `try/catch` around business outcomes.
- **Closed error-code set.** `BookingErrorCode` (see Components and Interfaces) is a 10-member union matching Requirement 19.6 exactly. Adding an eleventh code is a breaking type change, which is deliberate — it forces every caller's exhaustiveness check to be revisited.
- **Validate before effect, always.** Each operation's handler runs schema validation, then domain-rule validation (slot rules, authorization, idempotency lookup), and only calls `StoragePort` mutation methods after every check passes. This ordering is what makes Property 11 provable: there is exactly one call site per operation where a `claim`/`putHold`/`putBooking`/`release` happens, and it is always the last step.
- **Authorize first, then look at state (`gateUnauthenticated` in `domain/holds.ts` and `domain/bookings.ts`).** `confirmHold`, `cancelHold`, `cancelBooking` and `reschedule` authorize before they report anything about the id (Requirements 8.5, 8.7, 8.11, 10.6, 11.4, 11.5, 11.12, 12.7; `security.md`). Without a valid Owner_Credential, an unknown id, a spent or wrong secret, and a non-actionable state (a Hold that is `confirmed` or `cancelled`, a Booking that is not `confirmed`) all return the same `UNAUTHORIZED`, with no details. The secret comparison still runs against a dummy hash when no real record exists, so the answers do not differ in cost. Only a valid Owner_Credential sees the detailed `VALIDATION_ERROR` reasons `HOLD_NOT_FOUND`, `HOLD_NOT_HELD`, `BOOKING_NOT_FOUND` and `BOOKING_NOT_CONFIRMED`, and `HOLD_EXPIRED`. An expired Hold reports `HOLD_EXPIRED` also to the holder of the correct Confirmation_Code, and to nobody else. The failed-attempts counter only moves for a real `held`, unexpired Hold that receives a wrong code; unknown ids, expired Holds and requests with no code never touch it.
- **Compensating rollback for the email step.** `createHold` is the one place where a storage mutation (the claim) happens before a side effect (the email) that can fail. On `EmailPort` failure, the handler calls `release` on the same blocks it just claimed before returning `EMAIL_DELIVERY_FAILED`, so the net effect of a failed hold creation is zero (Requirement 7.7). Confirmation/cancellation/reschedule notices run _after_ their state change commits and their failure does not roll back (Requirement 18.5) — the difference is deliberate: a hold the customer never learns the code for is useless and must not block the slot, but an already-confirmed booking is real regardless of whether the notice email arrives.
- **Clock failure has no fallback.** If `ClockPort.now()` rejects or returns a value that fails `time/`'s instant validation, the handler returns `CLOCK_FAILURE`-shaped detail inside a `VALIDATION_ERROR` (there is no dedicated code for this in the closed set per Requirement 19.6's exact list, so it is surfaced as `VALIDATION_ERROR` with `details.cause = 'clock_failure'`) and performs no mutation. `Date.now()` is never referenced in `domain/*`; an ESLint `no-restricted-globals` rule enforces this.
- **Local-time rejection is always the first domain check.** Before any slot/overlap logic runs, every `Local_DateTime` input is passed through `time/`'s `disambiguation: 'reject'` path; a `RangeError` from `temporal-polyfill` is caught at that single boundary and translated into `LOCAL_TIME_NONEXISTENT` or `LOCAL_TIME_AMBIGUOUS` with the field name and offsets attached, per Property 10.

## Testing Strategy

**Dual approach.** Property-based tests (Correctness Properties above) cover the universal behaviors that must hold across the whole input space — overlap, concurrency, DST, idempotency, secret handling. Unit tests cover concrete examples, integration points, and the specific error-naming/boundary cases the prework classified as `example` or `edge-case` rather than folding into a property (e.g. "nonexistent service id returns an error naming that service", "Max_Confirmation_Attempts defaults to 5 when absent from config", "an empty Service_Sequence is rejected"). Per `testing.md`, unit tests stay few and targeted; properties carry the input-space coverage.

**Property test configuration.** All `fast-check` properties run with `fc.assert(fc.property(...), { numRuns: 100 })` or higher at minimum. Each test file imports arbitraries from `packages/core/src/test/arbitraries/` instead of redefining them. When a property fails, the shrunk counterexample and seed are captured and added as a permanent regression unit test alongside the property, per `testing.md`'s reproducibility rule — property tests are never weakened or deleted to make a change pass (`booking-invariants.md`).

**Clock and zone discipline.** Every test — property or unit — injects a fake `ClockPort` with an explicit, settable instant; no test reads the real system clock. DST-related properties (3, 4, 10) iterate over the named zones from `testing.md` (`Europe/Madrid`, `America/New_York`, `Australia/Lord_Howe`) plus `Pacific/Chatham` for an additional unusual-offset zone, using a small curated table of known transition instants for those zones rather than searching for transitions at runtime, so tests stay fast and deterministic. Property 17.5 (machine-time-zone independence) is exercised by running a subset of the suite with `process.env.TZ` set to `UTC`, `Europe/Madrid`, and `Pacific/Kiritimati` in CI and asserting identical results.

**Concurrency.** Property 2 and the retry-concurrency branch of Property 6 use `Promise.all` against the `MemoryStorageAdapter`, per `testing.md`'s guidance, rather than real timing races — the adapter's atomicity is what is under test, not wall-clock scheduling.

**Storage_Port contract suite.** `packages/core/src/test/storage-contract.ts` exports a single `runStorageContractSuite(makeAdapter: () => StoragePort)` function containing every storage-level assertion from Properties 1, 2, 6, 9, and 11, plus the read-of-nonexistent-id and idempotent-release unit checks (Requirements 16.4, 16.8). `adapters/memory-storage.test.ts` calls it once today; any future adapter (DynamoDB, out of scope here) calls the same function so "100% of the contract suite passes for every adapter" (Requirement 16.11) is enforced by construction rather than by a separate checklist.

**Mock-based unit tests for side effects.** Email sending (hold-code delivery, confirm/cancel/reschedule notices) and the console adapter's failure path are tested with a mock `EmailPort`/mocked `process.stdout.write`, asserting call count, arguments, and non-blocking failure behavior (Requirements 7.3, 18.2, 18.4, 18.6) — not property tests, per the workflow's guidance that side-effect-only operations use mocks rather than PBT.

**Config validation and startup checks.** `catalog.ts`'s loader is tested with targeted unit tests for each boundary (duration 0/1/1440/1441, buffer −1/0/1440/1441, zone name typos, `Max_Confirmation_Attempts` absent/0/1/100/101, retention period out of range causing a startup failure) rather than a property, since these are config-shape checks with a small, enumerable boundary set (Requirements 1.2, 1.6, 6.2, 8.13, 14.10).

**Architecture checks.** An ESLint rule (`no-restricted-imports` scoped to `packages/core/src/**`, denying any import outside the package plus `temporal-polyfill`) enforces Requirement 16.12 ("no AWS SDK, adapter, or network library import in engine code") and runs in `npm run lint`, which CI already executes on every push (`.github/workflows/ci.yml`).

**Out of scope for this spec's tests** (confirmed with the user): no HTTP-level tests, no DynamoDB adapter tests, no MCP tool tests, no deposit/class/table logic — those belong to the specs that build those packages against the ports and types defined here.
