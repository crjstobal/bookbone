# Design Document

## Overview

`examples/barbershop` is a private workspace package that wires `@bookbone/core`'s public API (`createEngine`, `MemoryStorageAdapter`, `ConsoleEmailAdapter`, the `ClockPort`/`EmailPort` interfaces, and the request/response shapes under `packages/core/src/index.ts`) to one fictional Madrid barbershop, seeds it with confirmed appointments, and runs an end-to-end demo that prints every step of the customer journey to the console. It contains no booking logic of its own: every rule (overlap, lead time, hold expiry, idempotency, DST) comes from the engine, and the example's own code is limited to configuration data, local wiring of the three ports, a demo script, and tests.

Two facts about the current `packages/core` sources drive the design:

- `loadConfig` (`packages/core/src/domain/catalog.ts`) only validates the fields it knows (`businessTimeZone`, `services`, `staff`, `holidays`, `minimumLeadTimeMinutes`, `holdDurationMinutes`, `maxConfirmationAttempts`, `cancellationDeadlineMinutes`, `idempotencyKeyRetentionMinutes`) and silently drops anything else when it builds the returned `EngineConfig` — it does not reject unknown top-level fields the way request validators do (`domain/validation.ts`'s `rejectUnknown`). Display data (price, branding) must therefore live in a sibling structure, never spread into the object passed to `loadConfig`, or it would be dropped without any error.
- Node 22 runs TypeScript source with type-stripping only for syntax that does not require code generation; `packages/core`'s relative imports use `.js` extensions for `.ts` files (NodeNext resolution), which Node's native stripping does not rewrite. The repository already works around this inside `packages/core` only because nothing executes it directly — `vitest` transpiles on the fly. The example needs an executable entry point, so it needs a TypeScript runner. This design adds `tsx` (see ADR 0012 below).

## Research: running TypeScript directly on Node 22

Three options were compared for running the demo's CLI entry point:

1. **Node's native type stripping** (`node file.ts`, stable since Node 22.6 per [Node's TypeScript docs](https://nodejs.org/api/typescript.html)). Rejected: it does not perform module resolution rewriting, and `packages/core`'s NodeNext-style `./engine.js` imports for `.ts` files are exactly the case the requirements call out as broken under plain Node execution.
2. **`ts-node`**. Rejected without a trial: the project already avoids it elsewhere, and multiple current sources describe it as superseded by `tsx` for ESM projects on modern Node ([octokit/webhooks.js#1115](https://github.com/octokit/webhooks.js/pull/1115) replaced `ts-node` with `tsx`; a 2026 guide on running TypeScript on Node ranks `tsx` as the faster, ESM-friendly alternative — [copyprogramming.com](https://copyprogramming.com/howto/node-js-not-running-typescript-file)).
3. **`tsx`**. Selected. `tsx`'s own docs state it targets compatibility with "all maintained versions of Node" ([tsx.is/getting-started](https://tsx.is/getting-started)), and the npm registry's `view` output for the package (checked directly, since general web results only had build-adjacent snippets) confirms the current state needed to pin a version safely:
   - Latest published version: `4.23.15` (`dist-tags.latest`), published 2026-09-20.
   - `engines.node`: `>=18.0.0` — compatible with this repository's pinned Node 22 (`.nvmrc` = `22`, `package.json` `engines.node` = `>=22 <23`).
   - Dependencies: `esbuild` (`~0.28.0`, native binary, already how the project's other tooling — `vitest`, which depends on esbuild transitively — runs) and an optional `fsevents` for macOS file watching, unused by this project since the demo runs once and exits, not in watch mode.

   `tsx` is selected over `ts-node` because it transpiles with `esbuild` (fast, no type-checking at run time — type checking stays with `npm run typecheck`'s separate `tsc --noEmit`), and over native stripping because it rewrites `NodeNext`-style relative imports correctly, which is the one thing `packages/core`'s existing source layout requires.

### ADR 0012 (new)

Per `tech.md`'s "no new dependency without a short ADR" rule, this spec adds `docs/adr/0012-tsx-for-running-typescript-examples.md` (numbering continues from ADR 0011) and a new row in `docs/adr/README.md`'s index:

```markdown
# 0012: tsx for running TypeScript examples

Status: Accepted

## Context

Example demo scripts (starting with `examples/barbershop`) need to run as plain TypeScript source
from the repository root with `npm run dev`, with no build step, on Node 22. Node 22's native
type-stripping (stable since 22.6, see https://nodejs.org/api/typescript.html) does not rewrite
`NodeNext`-style relative imports, and `packages/core`'s source files use `./engine.js`-style
imports for `.ts` files precisely because the project targets `NodeNext` module resolution. Running
an example's CLI entry point with plain `node` therefore fails on the first cross-file import into
`packages/core`.

## Decision

- Use `tsx` (`4.23.15`, pinned exact, `engines.node >=18.0.0`) as a root development dependency to
  run example entry points (`npm run dev`, `demo:barbershop`, and any future example's demo script).
- `tsx` is a root devDependency, not a dependency of any example or of `packages/core`, so production
  builds and `packages/core`'s own architecture rules are unaffected.
- Do not add `ts-node`; `tsx`'s esbuild-based transform is faster and already matches how `vitest`
  (an existing dependency) transpiles TypeScript on the fly.

## Consequences

- One new pinned root devDependency (`tsx@4.23.15`) and its transitive `esbuild` dependency, recorded
  in `package-lock.json`.
- Type checking stays separate (`tsc --noEmit` via `npm run typecheck`); `tsx` does not type-check.
- Revisit if the project later adds a bundled build step for examples, or once the project's minimum
  Node version makes native stripping handle `NodeNext` relative imports.
```

This design specifies the ADR's exact content; whether the workflow that produced this design is permitted to create the ADR file and index entry directly is noted again under Testing Strategy / Open Items below — if not, implementing task 1 of `tasks.md` creates both files verbatim from this section.

## Architecture

```mermaid
flowchart TB
    subgraph example["examples/barbershop (this spec)"]
        CONFIG["bookbone.config.ts\n(Engine_Config, services/export)"]
        PRESENTATION["presentation.ts\n(Catalog_Presentation, Branding)"]
        SEED["seed.ts\n(Seed_Data)"]
        RUNTIME["runtime.ts\n(Local_Runtime factory:\nFixed_Clock | System_Clock,\nMemoryStorageAdapter, Capturing_Email)"]
        FLOW["demo-flow.ts\n(Demo_Flow steps, callable from tests)"]
        CLI["demo.ts\n(thin CLI entry: run flow, print, exit code)"]
        CLI --> FLOW
        FLOW --> RUNTIME
        FLOW --> CONFIG
        FLOW --> PRESENTATION
        FLOW --> SEED
    end
    subgraph core["@bookbone/core (unchanged)"]
        API["createEngine, loadConfig, getAvailability,\ncreateHold, confirmHold, bookDirect, cancel, reschedule"]
        MEM["MemoryStorageAdapter"]
        CONSOLE["ConsoleEmailAdapter"]
    end
    RUNTIME -->|wires| API
    RUNTIME -->|constructs| MEM
    RUNTIME -->|wraps| CONSOLE
```

The example depends on `@bookbone/core` only; it never imports an adapter, the AWS SDK, or any `packages/core/src/**` path other than the package's public entry (`@bookbone/core`'s `exports`/`main`). The dependency direction matches `structure.md`: an example is "configuration plus seed data and branding" with no engine logic.

### File layout under `examples/barbershop`

```
examples/barbershop/
  package.json              private package, depends on @bookbone/core (exact version), tsconfig extends root
  tsconfig.json              extends ../../tsconfig.base.json, includes src/** and test/**
  .env.example                placeholder BOOKBONE_DEMO_CLOCK and BOOKBONE_OWNER_API_KEY
  README.md                   per Requirement 10
  src/
    bookbone.config.ts         Barbershop_Config: business name, model 'services', Engine_Config
    presentation.ts            Catalog_Presentation + Branding, keyed by Engine_Config identifiers
    seed.ts                    Seed_Data: fixture appointments, seedDemo(engine, ownerCredential) function
    runtime.ts                 createLocalRuntime(): { engine, clock, emailLog, ownerCredential }
    clocks.ts                  FixedClock and SystemClock, both implementing ClockPort
    capturing-email.ts         CapturingEmail implementing EmailPort, wraps ConsoleEmailAdapter
    demo-flow.ts                runDemoFlow(runtime): ordered steps, returns a report object; no process.exit
    demo.ts                     CLI entry: calls runDemoFlow, prints the report, sets process.exitCode
    branding/
      logo.svg                  placeholder logo file referenced by Branding.logoPath
  test/
    config.test.ts              Requirement 2.8-2.10, 9.2
    presentation.test.ts        Requirement 3.2, 3.6, 9.3
    seed.test.ts                Requirement 4.2-4.6, 9.9
    demo-flow.test.ts            Requirement 6, 7, 9.4-9.8, 9.11
    architecture.test.ts         Requirement 1.3, 9.10 (import-boundary + no-secret-looking-string checks)
```

This mirrors `packages/core/src`'s pattern of one `*.ts` paired with a `*.test.ts`, placed in a sibling `test/` directory as `structure.md` allows ("Test files sit next to the source as `*.test.ts`, or in `test/` for cross-module tests" — here, nearly every test exercises more than one module through the Local_Runtime, so `test/` is used throughout for consistency rather than mixing both conventions in one small package).

### Why the Demo Flow is a separate module from the CLI

Requirement 9.4's tests must call the flow directly, not spawn a subprocess (this supersedes the child-process test originally in Requirement 9.11, now removed from requirements.md). Splitting `demo-flow.ts` (pure async function, returns data) from `demo.ts` (reads environment variables, prints, sets `process.exitCode`) means:

- Tests import `runDemoFlow` and assert on its returned report object with a fast, in-process `MemoryStorageAdapter` and `FixedClock` — no spawning, no parsing of console output.
- The thin CLI (`demo.ts`) is the only file that touches `process.stdout`/`process.exitCode` directly, kept short enough that it needs no dedicated unit test beyond the existing `demo-flow.test.ts` coverage of the function it calls.

## Components and Interfaces

### Presentation kept separate from `EngineConfig`

```typescript
// presentation.ts
import type { ServiceId, StaffMemberId } from '@bookbone/core';

export interface ServicePresentation {
  readonly displayName: string;
  readonly shortDescription: string;
  /** Informational only; never read by any booking calculation. */
  readonly displayPrice: { readonly amount: number; readonly currency: string };
}

export interface StaffPresentation {
  readonly displayName: string;
}

export interface CatalogPresentation {
  readonly services: Readonly<Record<ServiceId, ServicePresentation>>;
  readonly staff: Readonly<Record<StaffMemberId, StaffPresentation>>;
}

export interface Branding {
  readonly businessName: string;
  readonly tagline: string;
  readonly primaryColor: string; // "#RRGGBB"
  readonly secondaryColor: string;
  readonly accentColor: string;
  readonly logoPath: string; // relative to examples/barbershop, must exist
}
```

`bookbone.config.ts` exports `engineConfig: EngineConfig` (the exact shape `loadConfig` accepts) and, as siblings in the same module (not nested inside `engineConfig`), `catalogPresentation: CatalogPresentation` and `branding: Branding`. Nothing in `presentation.ts` or `bookbone.config.ts`'s non-`engineConfig` exports is ever passed to `loadConfig`, `createHold`, `bookDirect`, or any other engine call — this is what keeps `displayPrice` informational only (Requirement 3.5) and keeps `loadConfig`'s silent-drop behavior from ever mattering: a value spread into `engineConfig` is never produced in the first place, because the two structures are never merged.

### `EngineConfig` values (concrete, per the user's decision)

```typescript
export const engineConfig: EngineConfig = {
  businessTimeZone: 'Europe/Madrid' as IanaZone,
  services: [
    {
      id: 'mens-cut' as ServiceId,
      durationMinutes: 15,
      bufferMinutes: 5,
      eligibleStaff: ['marco', 'lucia', 'diego'],
    },
    {
      id: 'beard-trim' as ServiceId,
      durationMinutes: 15,
      bufferMinutes: 5,
      eligibleStaff: ['marco', 'lucia'],
    },
    {
      id: 'color' as ServiceId,
      durationMinutes: 60,
      bufferMinutes: 10,
      eligibleStaff: ['lucia', 'diego'],
    },
  ],
  staff: [
    {
      id: 'marco' as StaffMemberId,
      capacity: 1,
      // Split shift, Tuesday-Saturday (shop closed Sunday=0 and Monday=1).
      workingHours: [2, 3, 4, 5, 6].flatMap((dayOfWeek) => [
        { dayOfWeek, startLocalTime: '09:30', endLocalTime: '13:30' },
        { dayOfWeek, startLocalTime: '16:00', endLocalTime: '20:00' },
      ]),
      timeOff: [{ startDate: '2026-12-24', endDate: '2026-12-26' }],
    },
    {
      id: 'lucia' as StaffMemberId,
      capacity: 1,
      workingHours: [2, 3, 4, 5].map((dayOfWeek) => ({
        dayOfWeek,
        startLocalTime: '10:00',
        endLocalTime: '18:00',
      })),
      timeOff: [],
    },
    {
      id: 'diego' as StaffMemberId,
      capacity: 1,
      workingHours: [3, 4, 5, 6].map((dayOfWeek) => ({
        dayOfWeek,
        startLocalTime: '11:00',
        endLocalTime: '19:00',
      })),
      timeOff: [],
    },
  ],
  holidays: [
    { date: '2026-01-06' },
    { date: '2026-05-01' },
    { date: '2026-05-15' }, // San Isidro, local Madrid holiday, normally a working Friday
    { date: '2026-12-08' },
  ],
  minimumLeadTimeMinutes: 60,
  holdDurationMinutes: 15,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 120,
  idempotencyKeyRetentionMinutes: 1440,
};
```

`mens-cut` and `beard-trim` share `marco` and `lucia` as eligible staff (Requirement 2.3's "at least two"). All four holidays fall on dates that would otherwise be open per the working-hours rules above (`2026-01-06` is a Tuesday, `2026-05-01` a Friday, `2026-05-15` a Friday, `2026-12-08` a Tuesday). This is a worked example; the design does not require the implementer to re-derive it, only to keep these exact values per the user's decision, and to add the architecture/config unit tests (Requirement 2.9, 9.2) that confirm every value stays inside the engine's documented ranges (`domain/catalog.ts`'s `isIntIn`/`isId`/`HHMM_RE` checks).

### Local Runtime wiring

```typescript
// clocks.ts
export class FixedClock implements ClockPort {
  private current: Instant;
  constructor(initial: Instant) {
    this.current = initial;
  }
  now(): Promise<Instant> {
    return Promise.resolve(this.current);
  }
  advance(seconds: number): void {
    /* recompute this.current */
  }
}

export class SystemClock implements ClockPort {
  now(): Promise<Instant> {
    return Promise.resolve(formatIsoNow());
  } // node:process real time, formatted as Instant
}
```

```typescript
// capturing-email.ts
export interface CapturedMessage extends EmailMessage {
  readonly sentAt: number; // sequence index, for "find the latest message to X"
}

export class CapturingEmail implements EmailPort {
  readonly messages: CapturedMessage[] = [];
  constructor(private readonly inner: EmailPort) {}
  async send(message: EmailMessage): Promise<EmailResult> {
    const result = await this.inner.send(message);
    this.messages.push({ ...message, sentAt: this.messages.length });
    return result;
  }
}

/** Confirmation_Code format matches CONFIRMATION_CODE_LENGTH/CODE_ALPHABET from @bookbone/core's secrets module indirectly: 8 unambiguous uppercase chars. */
const CODE_RE = /\b([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8})\b/;

export function extractConfirmationCode(message: EmailMessage): string | undefined {
  return CODE_RE.exec(message.body)?.[1];
}
```

`CapturingEmail` wraps `ConsoleEmailAdapter` unchanged (Requirement 5.2): the console output a judge sees is produced by the real adapter, and the wrapper only records a copy for the demo/tests to read the code back out — it never invents or reformats the message.

```typescript
// runtime.ts
export interface LocalRuntime {
  readonly engine: BookingEngine;
  readonly clock: ClockPort & { advance?(seconds: number): void };
  readonly capturingEmail: CapturingEmail;
  readonly ownerCredential: string;
}

export function createLocalRuntime(): LocalRuntime {
  const clock =
    process.env.BOOKBONE_DEMO_CLOCK === 'system'
      ? new SystemClock()
      : new FixedClock(DEFAULT_FIXED_INSTANT); // 2026-12-07T09:00:00Z (Monday, local Madrid 10:00 CET)
  const capturingEmail = new CapturingEmail(new ConsoleEmailAdapter());
  const ownerCredential =
    process.env.BOOKBONE_OWNER_API_KEY?.trim() || randomBytes(16).toString('hex');
  const storage = new MemoryStorageAdapter({ clock });
  const engine = createEngine({ storage, clock, email: capturingEmail, ownerCredential });
  return { engine, clock, capturingEmail, ownerCredential };
}
```

This single factory (Requirement 5.9) is imported by both `demo-flow.ts` and every test file, so the demo and the tests are guaranteed to share one wiring path — there is no second, test-only construction of the engine that could silently drift from what the CLI runs.

The default fixed instant is `2026-12-07T09:00:00Z`, which is `2026-12-07T10:00:00+01:00` in `Europe/Madrid` (CET, winter time) — a Monday. Per the user's decision this stays the default even though the shop is closed on Mondays per the working-hours table above: the demo's first availability query (Requirement 6.2) asks for five calendar dates starting from the Fixed_Clock's local date, so it naturally shows "Monday: no slots, shop closed" as its first printed line before Tuesday–Saturday results, which is a reasonable demonstration of the closed-day rule rather than a problem to fix by moving the clock.

### Demo flow (callable from tests)

```typescript
// demo-flow.ts
export interface DemoStepResult {
  readonly title: string;
  readonly ok: boolean;
  readonly detail: string; // human-readable summary, secrets/PII already redacted
}

export interface DemoReport {
  readonly steps: readonly DemoStepResult[];
  readonly allOk: boolean;
}

export async function runDemoFlow(runtime: LocalRuntime): Promise<DemoReport> {
  const steps: DemoStepResult[] = [];
  // 1. loadConfig + seedDemo, print business name/zone/seed count
  // 2. getAvailability for mens-cut across 5 local dates, including the 2026-12-08 holiday
  // 3. createHold on the first listed slot
  // 4. confirmHold using extractConfirmationCode(capturingEmail.messages at that point)
  // 5. reschedule using the Management_Token
  // 6. cancel using the Management_Token, then list availability again
  // 7. multi-service booking: mens-cut then beard-trim, hold + confirm
  // 8. rejected double booking: same staff/overlapping start, expect SLOT_UNAVAILABLE
  return { steps, allOk: steps.every((s) => s.ok) };
}
```

Each numbered step in the implementation pushes exactly one `DemoStepResult`, matching Requirement 6.9's "numbered title, outcome, and on failure the stable error code" — `detail` includes `error.code` when a step's engine call returns `ok: false` unexpectedly, and for step 8 a successful `SLOT_UNAVAILABLE` rejection is recorded as `ok: true` per Requirement 7.5.

### Thin CLI entry

```typescript
// demo.ts
import { createLocalRuntime } from './runtime.js';
import { runDemoFlow } from './demo-flow.js';

const runtime = createLocalRuntime();
const report = await runDemoFlow(runtime);
for (const step of report.steps) {
  console.log(`${step.ok ? 'OK' : 'FAIL'}  ${step.title}: ${step.detail}`);
}
process.exitCode = report.allOk ? 0 : 1;
```

`demo.ts` contains no booking logic and no branching beyond printing and the exit code, so Requirement 6.10/6.11 (non-zero exit on an unexpected failure, zero otherwise) is satisfied by `report.allOk` alone.

### Root wiring changes

- `package.json`: add `"examples/*"` to `workspaces`; add `"tsx": "4.23.15"` to `devDependencies`; add scripts:
  ```json
  "dev": "tsx examples/barbershop/src/demo.ts",
  "demo:barbershop": "tsx examples/barbershop/src/demo.ts"
  ```
- `tsconfig.json`: extend `include` to `["packages/*/src/**/*.ts", "packages/*/test/**/*.ts", "examples/*/src/**/*.ts", "examples/*/test/**/*.ts", "vitest.config.ts"]`.
- `vitest.config.ts`: extend `include` to add `'examples/*/src/**/*.test.ts'` and `'examples/*/test/**/*.test.ts'`.
- `eslint.config.js`: no change needed to the existing `packages/core/src/**` restricted-imports rules; the example is covered by the default `tseslint.configs.recommended` block and its own `architecture.test.ts` (an ESLint `no-restricted-imports` rule scoped to `examples/barbershop/src/**` mirroring the core's `thirdPartyPattern`/`awsPattern` could be added here too, but a plain Vitest-based source scan test is simpler for a single example package and keeps ESLint config free of per-example additions as more examples are added later).
- `CHANGELOG.md`: add an `[Unreleased]` entry for the barbershop example and the root workspace/`tsx` change.
- `README.md`: link to `examples/barbershop/README.md`.

## Data Models

The example introduces no new domain types; it only narrows and composes `@bookbone/core`'s exported types:

```typescript
// seed.ts
export interface SeedAppointment {
  readonly serviceSequence: readonly ServiceId[];
  readonly staffAssignments: readonly StaffMemberId[];
  readonly start: string; // Local_DateTime, "YYYY-MM-DDTHH:mm" in Europe/Madrid, or an explicit-offset instant
  readonly customer: { readonly name: string; readonly email: string }; // @example.com only
  readonly idempotencyKey: string; // fixed per appointment, e.g. "seed-001"
}

export const seedAppointments: readonly SeedAppointment[] = [/* 3-10 entries, see Requirement 4 */];

export async function seedDemo(
  engine: BookingEngine,
  ownerCredential: string,
): Promise<Result<readonly BookDirectResult[], BookingError>> {
  // calls engine.bookDirect for each entry with the Owner_Credential; stops and returns the
  // first error, naming the appointment, if any bookDirect call fails (Requirement 4.3).
}
```

Every `SeedAppointment.start` is later than `DEFAULT_FIXED_INSTANT` plus `minimumLeadTimeMinutes` (Requirement 4.5) and avoids `Europe/Madrid`'s 2026 clock-change local times (the last Sunday of March and October), satisfying Requirement 4.6 by construction — the design does not add new DST-detection logic; it simply picks seed dates and times that are nowhere near `2026-03-29` or `2026-10-25`.

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

Most of this example's requirements describe fixed configuration data, a scripted demo sequence, and printed output — they do not vary across an input space, so property-based testing does not apply to them (per the design guidance: configuration validation and side-effect/CLI-output checks belong to example-based and integration tests, not PBT). The booking engine's own universal correctness properties (overlap, idempotency, DST handling, authorization, secret handling) are already covered by `fast-check` property tests in the `booking-engine-core` spec (`packages/core/src/domain/*.test.ts`) and are not re-derived here; this example calls the engine as a black box and inherits those guarantees rather than re-proving them.

Two genuinely universal behaviors remain, both about the example's own code rather than the engine's:

### Property 1: The example's `EngineConfig` always passes engine validation

_For all_ mutations of the committed `engineConfig` object that only reorder its arrays (`services`, `staff`, `holidays`, and each staff member's `workingHours`/`timeOff`) without changing their contents, passing the mutated config to `loadConfig` succeeds and returns a config that is equal (as a set, ignoring order) to the unmutated one. This guards against an implementation accidentally depending on array order inside `bookbone.config.ts` and catches a config that only happens to validate because of a lucky array order.

**Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

- **Test file**: `examples/barbershop/test/config.test.ts`
- **Arbitraries**: `fc.shuffledSubarray`-style permutations (full-length shuffles via `fc.array(fc.constant(undefined)).map(() => shuffle(arr))`, or simply `fc.permutation` if available in the pinned `fast-check@4.11.0`; otherwise a small hand-written Fisher-Yates driven by `fc.integer` draws) applied independently to `services`, `staff`, `holidays`, and each staff member's `workingHours` and `timeOff`.
- **Assertion**: `loadConfig(permuted).ok === true` for every permutation, and the returned config's `services`/`staff`/`holidays` arrays, compared as sets of deep-equal entries, match the original `engineConfig`'s arrays.

### Property 2: The demo flow is deterministic under the Fixed Clock

_For all_ independent runs of `runDemoFlow` against a freshly created `LocalRuntime` using the `FixedClock` at the same configured instant, with the same seed data and the same sequence of random identifiers replaced by placeholders, the two runs produce `DemoReport`s with the same `steps[i].ok` value and the same `steps[i].title` at every index `i`, and the same `steps[i].detail` after redacting `Hold`/`Booking` identifiers, `Confirmation_Code`s, and `Management_Token`s.

**Validates: Requirements 8.6**

- **Test file**: `examples/barbershop/test/demo-flow.test.ts`
- **Arbitraries**: none beyond running the fixed, already-deterministic flow twice (`fc` is not strictly necessary here since there is no input space to range over beyond "run again"; the test is written as a single repeated-execution assertion, run under `fc.assert(fc.property(fc.constant(null), async () => { ... }), { numRuns: 1 })` only if the project's convention prefers every test file to use the same `fast-check` harness for consistency — otherwise a plain `it()` with two sequential calls is equally valid and is what this design recommends, since there is no meaningful "100 iterations" story for a property with no varying generator input).
- **Assertion**: a redaction function strips known identifier/secret shapes (hex `newId()` output, the 8-character confirmation code alphabet, the base64url management token) from each `detail` string before comparing; the two reports are deep-equal after redaction.

Everything else — catalog/branding consistency (Requirement 3), seed idempotency (Requirement 4.4, enumerable: run seeding twice, assert one booking per entry — an example-based check, not a property, since "twice" is the only case that matters), the specific availability/hold/confirm/reschedule/cancel/multi-service/double-booking example-based assertions of Requirements 6 and 7, and the import-boundary/secret-pattern checks of Requirement 9.10 — are enumerable, scripted scenarios with no meaningful "for all inputs" statement once the fixed catalog and fixed clock are given, so they are implemented as ordinary Vitest unit/integration tests per the Testing Strategy below rather than forced into property form.

## Error Handling

- **The example never invents an error code.** Every `BookingError` the demo or tests observe is produced by `@bookbone/core`; the example's own code only wraps engine calls (`seedDemo`, `runDemoFlow`) and propagates `Result`s unchanged, or throws a plain `Error` for conditions that are purely the example's own setup bugs (a missing env var is not one of these — it has documented fallback behavior, not an error).
- **Seeding stops at the first failure.** Per Requirement 4.3, `seedDemo` iterates `seedAppointments` in order and returns the first `err(...)` immediately, naming the appointment's `idempotencyKey` in the thrown/returned error's `details`, rather than attempting partial recovery. Both `demo.ts` (exit code 1, printed error) and the Local_Runtime startup path used by tests treat this the same way.
- **Missing confirmation code in a captured message is a stop condition, not a retry.** `extractConfirmationCode` returning `undefined` inside `demo-flow.ts` throws a plain `Error('No Confirmation_Code found for hold <id>')` (Requirement 5.10); `demo.ts` catches nothing special here — an uncaught rejection from `runDemoFlow` is allowed to crash the process with a non-zero exit code, since this condition indicates a bug in the example's own wiring (the email adapter or the regex), not a recoverable business outcome.
- **The double-booking step inverts success/failure on purpose.** Step 8 of the demo flow is the one place `ok: false` from the engine (`SLOT_UNAVAILABLE`) is the expected, "healthy" result; `demo-flow.ts` encodes this locally (`result.ok === false && result.error.code === 'SLOT_UNAVAILABLE'` sets that step's `DemoStepResult.ok = true`), and a surprising `result.ok === true` for that call sets `ok = false` for the step, consistent with Requirement 7.5.
- **Clock and config failures surface exactly as the engine reports them.** The example does not add a fallback when `ClockPort.now()` throws or `loadConfig` rejects; `runDemoFlow`'s first step already requires both to succeed before anything else runs, so any such failure is visible as step 1 failing with the engine's own `VALIDATION_ERROR` detail.

## Testing Strategy

**Unit and integration tests only; no property-based tests beyond the two listed above.** Per the design guidance, most of this example is configuration data plus a scripted, enumerable scenario, which is exactly the case where PBT does not add value over a handful of representative, well-chosen examples feeding the real engine. Property tests here are reserved for the two statements in "Correctness Properties" that genuinely range over an input space (array permutations; repeated execution).

- **`config.test.ts`**: asserts `loadConfig(engineConfig).ok === true` (Requirement 2.8); builds the three documented invalid mutations — invalid IANA zone, a staff reference inside `eligibleStaff` that does not exist — and asserts each specific `VALIDATION_ERROR` (Requirement 2.9, now two cases per the resolved open question on unknown-field rejection — `loadConfig` does not reject unknown fields, so that case was removed from the requirements and is not tested here); runs Property 1 (permutation invariance).
- **`presentation.test.ts`**: asserts every `ServiceId`/`StaffMemberId` in `engineConfig` has a `CatalogPresentation` entry and vice versa (Requirement 3.2); asserts every `Branding` color matches `/^#[0-9A-Fa-f]{6}$/` (Requirement 3.6); asserts `branding.logoPath` resolves to a file that exists on disk.
- **`seed.test.ts`**: runs `seedDemo` once against a fresh `LocalRuntime` and asserts one `Booking` per `seedAppointment` (Requirement 4.2); runs it a second time with the same storage and the same `idempotencyKey`s and asserts the booking count is unchanged (Requirement 4.4, idempotency-replay example test, not a property — "run it twice" is the entire specification); asserts a deliberately-broken seed entry (an invalid staff assignment) causes `seedDemo` to return an error naming that entry and leaves zero bookings from entries after it (Requirement 4.3).
- **`demo-flow.test.ts`**: the main integration suite. Builds one `LocalRuntime` per test (fresh `MemoryStorageAdapter`, fresh `FixedClock` at the default instant) and calls `runDemoFlow` directly — never spawns `demo.ts` as a subprocess, which is the explicit replacement for the removed child-process test (former Requirement 9.11). Asserts, across sub-tests sharing one flow run or several targeted partial runs: availability is non-empty on an open Tuesday, empty on the Monday closed day and on `2026-12-08`, and excludes `marco` during his `2026-12-24`–`2026-12-26` time off (Requirement 9.4); a `Hold` is not a `Booking` until `confirmHold` receives the extracted code, and a wrong code returns `UNAUTHORIZED` (Requirement 9.5); reschedule and cancel succeed with only the `Management_Token` and the freed slot reappears (Requirement 9.6); the multi-service booking's two blocks are back-to-back (`blocks[0].end === blocks[1].start`) and the double-booking attempt returns `SLOT_UNAVAILABLE` with availability unchanged (Requirement 9.7); advancing the `FixedClock` past `holdDurationMinutes` makes `confirmHold` return `HOLD_EXPIRED` and frees the slot (Requirement 9.8); runs Property 2 (deterministic repeat run).
- **`architecture.test.ts`**: a source-scan test (reading `examples/barbershop/src/**/*.ts` as text, following the same approach as `packages/core/src/architecture.test.ts`) asserting no import path other than `@bookbone/core`, `node:crypto`, or a relative path within the example appears in any source file (Requirement 1.3, 9.10), and that no string in `bookbone.config.ts` or `presentation.ts` matches common secret-key prefixes (`sk_live_`, `AKIA`, etc.) (Requirement 9.10). The same file asserts the root `package.json` declares `"tsx"` under `devDependencies` with a version string containing no `^`/`~` prefix, and that `docs/adr/README.md` lists ADR 0012, which is how the `tsx`/ADR requirements (Requirement 1.4, 8.4) get automated coverage rather than only manual review.
- **Existing root suites are unaffected.** `packages/core`'s test files and its own property tests are untouched; this spec adds files only under `examples/barbershop` and extends `include` globs at the root, per the Root Wiring Changes section.
- **CI.** `.github/workflows/ci.yml` already runs `npm ci`, `npm run lint`, `npm run typecheck`, and `npm test` from the root with no per-package steps, so the new workspace and its tests are picked up without a workflow change, satisfying Requirement 9.12.

## Open items carried into tasks.md

- **ADR file and index creation**: this design specifies the full text of `docs/adr/0012-tsx-for-running-typescript-examples.md` and the exact new row for `docs/adr/README.md` above. Whether this requirements-first design phase is itself permitted to create those two files, or whether file creation is deferred to the first implementation task, is a workflow-process question rather than a design question; `tasks.md`'s first task creates both files verbatim from the "ADR 0012 (new)" section of this document so the ADR exists before any code that depends on the new dependency is written.
