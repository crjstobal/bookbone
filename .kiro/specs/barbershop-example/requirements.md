# Requirements Document

## Introduction

This spec defines `examples/barbershop`, the example for the **services** booking model (product.md, model 1). A fictional barbershop in Madrid shows how a developer adapts Bookbone for a client: the customer picks the service first, the service fixes the duration, the buffer and the eligible barbers, and each barber is a resource with capacity 1 (ADR 0002).

Per structure.md an example is configuration, seed data and branding. It contains no engine logic. Everything that books, holds, confirms, cancels or reschedules comes from `@bookbone/core` (spec `booking-engine-core`), and the example only calls its public API: `createEngine`, `MemoryStorageAdapter`, `ConsoleEmailAdapter`, and the `ClockPort` and `EmailPort` interfaces.

The example must run on a developer machine or a judge's machine with no AWS account, no keys, and no network (product.md, ADR 0009). It ends with a runnable demo that walks the whole customer journey and prints each step: availability, hold, confirmation with the code from the console email, Management_Token, reschedule, cancel, plus a multi-service booking and a rejected double booking.

Facts about the repository that shape these requirements:

- `packages/core` already exports everything the example needs. No change to `packages/core` is required.
- `EngineConfig` has no field for a display name, price, colors or logo, and `loadConfig` silently drops fields it does not know instead of rejecting them. Display data therefore lives beside the engine configuration, not inside it, so that it is never lost without notice.
- The root `package.json` only lists `packages/*` as workspaces, the root `tsconfig.json` and `vitest.config.ts` only include `packages/*`, and no root `dev` script exists. This spec adds the minimum root wiring so the example is a workspace, type-checked, linted and tested in CI. It adds one root development dependency, `tsx`, recorded in ADR 0012 (see the next point).
- Node 22 cannot run the core sources directly, because they import `./engine.js` for a file named `engine.ts`. The example therefore runs through `tsx`, added as a root development dependency pinned to an exact version (`4.23.15` at the time of writing, which declares `node >=18`) and recorded in ADR 0012 as tech.md requires.
- The engine delivers the Confirmation_Code only inside the email body. The demo must read the code from the same message the Console_Email_Adapter prints.

Out of scope: classes, tables, deposits, passes, MCP, HTTP API, web UI, DynamoDB, real email, payments, and any change to `packages/core`.

## Glossary

- **Example**: The folder `examples/barbershop` and everything in it.
- **Barbershop_Config**: The module `examples/barbershop/bookbone.config.ts`, which exports the business, engine, catalog and branding data of the Example as plain data.
- **Engine_Config**: The part of the Barbershop_Config that has the exact shape of `EngineConfig` from `@bookbone/core`.
- **Catalog_Presentation**: Display-only data per Service and per Staff_Member (display name, short description, display price), keyed by the identifiers used in the Engine_Config.
- **Branding**: Plain data that describes the look of the business: business name, tagline, colors as hex strings, and logo file path.
- **Seed_Data**: Confirmed Bookings and customer records created at demo and test start so that availability is not empty or fully free.
- **Local_Runtime**: The wiring of the Example: `MemoryStorageAdapter`, a Clock_Port implementation, and an Email_Port implementation that wraps the `ConsoleEmailAdapter`.
- **Capturing_Email**: Email_Port implementation of the Example that forwards each message to the `ConsoleEmailAdapter` unchanged and also records the message so the demo can read the Confirmation_Code.
- **Fixed_Clock**: Clock_Port implementation of the Example that returns a configured UTC instant and can be advanced by the caller.
- **System_Clock**: Clock_Port implementation of the Example that returns the current UTC instant of the machine.
- **Demo**: The runnable script of the Example that executes the Demo_Flow and prints each step to the console.
- **Demo_Flow**: The ordered steps of the Demo: load configuration, seed, list availability, create a Hold, confirm with the code, receive the Management_Token, reschedule, cancel, book a multi-service Service_Sequence, and attempt a double booking.
- **Demo_Command**: The npm command that starts the Demo from the repository root.
- **Booking_Engine**: The engine created by `createEngine` from `@bookbone/core`.
- **Service**, **Staff_Member**, **Service_Sequence**, **Slot**, **Hold**, **Booking**, **Confirmation_Code**, **Management_Token**, **Owner_Credential**, **Idempotency_Key**, **Clock_Port**, **Email_Port**, **Storage_Port**, **Business_Time_Zone**, **Minimum_Lead_Time**, **Hold_Duration**, **Max_Confirmation_Attempts**: As defined in the glossary of the `booking-engine-core` spec.

## Requirements

### Requirement 1: Example structure and workspace integration

**User Story:** As a developer forking Bookbone, I want the example to be a self-contained folder that follows the repository layout, so that I can copy it and adapt it for a client.

#### Acceptance Criteria

1. THE Example SHALL contain the Barbershop_Config, the Catalog_Presentation, the Branding, the Seed_Data, the Local_Runtime, the Demo, its tests, and a README, and SHALL contain no Booking_Engine logic (no availability, overlap, hold, confirmation, cancellation, rescheduling, idempotency or time zone calculation).
2. THE Example SHALL declare in its `package.json` a private package that depends only on `@bookbone/core` with the exact version of the core package, and SHALL add no other dependency.
3. THE Example SHALL import from `@bookbone/core` only symbols that its public entry point exports, and SHALL NOT import from any other module path of `packages/core`.
4. THE repository root SHALL list `examples/*` in the npm workspaces, and SHALL include the Example sources and tests in the TypeScript project and in the Vitest `include` patterns, so that `npm run typecheck`, `npm run lint` and `npm test` cover the Example.
5. WHEN `npm ci` runs on a clean checkout, THE repository SHALL install without any change to `package-lock.json` other than the workspace entry of the Example and the entries of `tsx` and its transitive dependencies.
6. THE Example SHALL leave the files under `packages/core` unchanged.
7. IF a symbol that the Example needs is not exported by `@bookbone/core`, THEN THE design phase SHALL record the symbol as an explicit dependency on a tiny export addition to `packages/core`, and the Example SHALL NOT work around the missing export by importing an internal path.

### Requirement 2: Barbershop configuration

**User Story:** As a developer, I want one config module that describes the barbershop, so that I can see exactly which fields to change for a client.

#### Acceptance Criteria

1. THE Barbershop_Config SHALL export the business name, the booking model value `services`, the Engine_Config, the Catalog_Presentation and the Branding as typed plain data, with no functions and no calls to the Booking_Engine.
2. THE Engine_Config SHALL set the Business_Time_Zone to `Europe/Madrid`.
3. THE Engine_Config SHALL define the Services `mens-cut` (15 minutes, 5 minutes buffer, three eligible staff), `beard-trim` (15 minutes, 5 minutes buffer, two eligible staff) and `color` (60 minutes, 10 minutes buffer, two eligible staff), where `mens-cut` and `beard-trim` share at least two eligible Staff_Members.
4. THE Engine_Config SHALL define three Staff_Members with capacity 1 and the identifiers `marco`, `lucia` and `diego`.
5. THE Engine_Config SHALL give `marco` a split shift on each working day (two Working_Hours intervals on the same day), and SHALL give `lucia` and `diego` one interval per working day with different weekly day sets, with the shop closed on Sunday and Monday.
6. THE Engine_Config SHALL define at least one Time_Off range for one Staff_Member and at least four Holidays that fall on dates the Madrid shop is normally open, including `2026-12-08`.
7. THE Engine_Config SHALL set the Minimum_Lead_Time to 60 minutes, the Hold_Duration to 15 minutes, the Max_Confirmation_Attempts to 5, the cancellation deadline to 120 minutes, and the idempotency key retention to 1440 minutes.
8. WHEN the Engine_Config is passed to `loadConfig` of the Booking_Engine, THE Booking_Engine SHALL accept it and return it unchanged.
9. IF a copy of the Engine_Config is modified to use an invalid IANA name, or to reference a Staff_Member that does not exist in an Eligible_Staff, THEN `loadConfig` SHALL reject the copy with a `VALIDATION_ERROR`, and the Example tests SHALL assert each of these two rejections.
10. THE Barbershop_Config SHALL contain no secret, API key, real email address or real person name.

### Requirement 3: Catalog presentation and branding

**User Story:** As a developer, I want display names, prices and brand colors kept as data next to the engine config, so that I can rebrand the example without touching booking rules.

#### Acceptance Criteria

1. THE Catalog_Presentation SHALL provide, for each Service identifier and each Staff_Member identifier of the Engine_Config, a display name, and for each Service a short description and a display price with a currency code.
2. IF a Catalog_Presentation entry refers to an identifier that is not in the Engine_Config, or an Engine_Config Service or Staff_Member has no Catalog_Presentation entry, THEN THE Example tests SHALL fail and name the identifier.
3. THE Branding SHALL define the business name, a tagline, a primary color, a secondary color and an accent color as `#RRGGBB` hex strings, and a logo path that points to an existing file inside the Example.
4. THE Example SHALL keep the display price and the Branding out of the Engine_Config, so that the Booking_Engine never receives a field it does not define.
5. THE Example SHALL treat the display price as informational data only and SHALL NOT use it in any calculation.
6. THE Example tests SHALL assert that every color in the Branding matches the pattern `#RRGGBB`.

### Requirement 4: Seed data

**User Story:** As a judge running the demo, I want the shop to have some existing appointments, so that availability looks realistic and a conflict can be shown.

#### Acceptance Criteria

1. THE Seed_Data SHALL define between 3 and 10 confirmed appointments, each with a Service_Sequence, a start, a Staff_Member assignment per Service, and a fictional Customer, with all emails on the reserved domain `example.com`.
2. WHEN the Local_Runtime starts, THE Example SHALL create each Seed_Data appointment through `bookDirect` of the Booking_Engine with the Owner_Credential and a fixed Idempotency_Key per appointment, and SHALL NOT write to the Storage_Port directly.
3. IF a Seed_Data appointment is rejected by the Booking_Engine, THEN THE Example SHALL stop the start-up with an error that names the appointment and the error code, and SHALL NOT continue with partial seed data.
4. WHEN the seeding runs twice against the same Storage_Port with the same Idempotency_Keys, THE Example SHALL leave exactly one Booking per Seed_Data appointment.
5. THE Seed_Data SHALL place every appointment at a start that is a valid Slot under the Engine_Config, later than the Fixed_Clock default instant plus the Minimum_Lead_Time.
6. THE Seed_Data SHALL write starts as local wall-clock times with the Business_Time_Zone, or as UTC instants with an explicit offset, and SHALL NOT use a local time that falls in a clock change of `Europe/Madrid`.

### Requirement 5: Local runtime wiring

**User Story:** As a judge, I want the example to run with no accounts or keys, so that I can try it in a minute.

#### Acceptance Criteria

1. THE Local_Runtime SHALL create the Booking_Engine with the `MemoryStorageAdapter`, a Clock_Port implementation and the Capturing_Email, and SHALL open no network connection and read no cloud credential.
2. THE Capturing_Email SHALL forward every message unchanged to the `ConsoleEmailAdapter`, SHALL return the result of that adapter, and SHALL record the message for the Demo.
3. THE Fixed_Clock SHALL return the configured UTC instant with millisecond precision, and SHALL change the returned instant only when the caller advances it.
4. WHERE the environment variable `BOOKBONE_DEMO_CLOCK` has the value `system`, THE Local_Runtime SHALL use the System_Clock, and WHEN the variable is absent or has any other value, THE Local_Runtime SHALL use the Fixed_Clock with the default instant defined in the Seed_Data (Monday 2026-12-07).
5. WHERE the environment variable `BOOKBONE_OWNER_API_KEY` is set to a non-empty value, THE Local_Runtime SHALL use it as the Owner_Credential, and WHEN the variable is absent, THE Local_Runtime SHALL generate a random Owner_Credential with a cryptographically secure source of at least 128 bits for that run.
6. THE Example SHALL contain no committed Owner_Credential value, and SHALL include a `.env.example` file with a placeholder value for `BOOKBONE_OWNER_API_KEY` and for `BOOKBONE_DEMO_CLOCK`.
7. THE Demo SHALL NOT print the Owner_Credential, and SHALL print the Management_Token only in the step that receives it, with an explicit note that it is shown for the demo only.
8. THE Local_Runtime SHALL give the `MemoryStorageAdapter` the same Clock_Port that it gives the Booking_Engine.
9. THE Local_Runtime SHALL expose a single factory function that returns the Booking_Engine, the clock, the Capturing_Email records and the Owner_Credential, so that the Demo and the tests share one wiring.
10. IF the Capturing_Email cannot find a Confirmation_Code in a message that the Demo expects to contain one, THEN THE Demo SHALL stop with an error that names the Hold, and SHALL NOT ask the user to type a code.

### Requirement 6: End-to-end demo flow

**User Story:** As a judge, I want a script that shows the full booking journey with readable output, so that I can see the engine work without reading code.

#### Acceptance Criteria

1. WHEN the Demo starts, THE Demo SHALL load the Engine_Config through `loadConfig`, run the seeding, and print the business name, the Business_Time_Zone and the number of seeded appointments.
2. WHEN the Demo lists availability, THE Demo SHALL request the Slots of `mens-cut` for the five local dates that start on the Fixed_Clock local date, and SHALL print for the first Slots of each date the local start time in the Business_Time_Zone, the UTC instant and the display name of the Staff_Member.
3. WHEN the Demo lists availability across the Holiday `2026-12-08`, THE Demo SHALL print that the date has no Slots and name the Holiday as the reason, using the Engine_Config data and not a hard-coded message per date.
4. WHEN the Demo creates a Hold on the first listed Slot, THE Demo SHALL pass the staff assignments taken from the `blocks` of that Slot, a fictional Customer and an Idempotency_Key, and SHALL print the Hold identifier and the expiration instant.
5. WHEN the Demo confirms the Hold, THE Demo SHALL read the Confirmation_Code from the message recorded by the Capturing_Email for that Hold, SHALL call `confirmHold` with that code, and SHALL print the Booking identifier and the status `confirmed`.
6. WHEN `confirmHold` returns a Management_Token, THE Demo SHALL keep it in memory and SHALL use it, and no Owner_Credential, to run the reschedule and the cancellation steps.
7. WHEN the Demo reschedules the Booking, THE Demo SHALL move it to a later valid Slot, and SHALL print the previous start, the new start and the Staff_Member.
8. WHEN the Demo cancels the Booking, THE Demo SHALL call `cancel` with the Management_Token, SHALL print the status `cancelled`, and SHALL list availability again to show that the released Slot is offered again.
9. THE Demo SHALL use a distinct Idempotency_Key for each mutation, and SHALL print for each step a numbered title, the operation outcome and, on failure, the stable error code.
10. IF a Demo step that is expected to succeed returns an error, THEN THE Demo SHALL print the error code and message, and SHALL end with a non-zero exit code.
11. WHEN every step ends as expected, THE Demo SHALL end with exit code 0.
12. THE Demo SHALL print customer emails in the console only through the Console_Email_Adapter message, and SHALL NOT print customer names or emails in any other line.

### Requirement 7: Multi-service booking and rejected double booking

**User Story:** As a judge, I want to see a multi-service appointment and a refused double booking, so that I can check two of the engine's core promises.

#### Acceptance Criteria

1. WHEN the Demo books the Service_Sequence `mens-cut` then `beard-trim`, THE Demo SHALL request availability for that sequence, create a Hold on the first returned Slot, confirm it with the code from the Capturing_Email, and print for each Service of the sequence the staff member, the start and the end.
2. THE Demo SHALL print that the Appointment_Blocks of the sequence are consecutive, by comparing the end of the first block with the start of the second block from the data that the Booking_Engine returned.
3. WHEN the Demo has a confirmed Booking, THE Demo SHALL attempt to create a second Hold for the same Staff_Member and an overlapping start, with a different Customer and a different Idempotency_Key, and SHALL print the error code `SLOT_UNAVAILABLE` as the expected outcome.
4. WHEN the second Hold is rejected, THE Demo SHALL print that the existing Booking is unchanged, by reading the availability of the Staff_Member again and showing that the overlapping Slot is still not offered.
5. WHEN the Demo attempts the double booking, THE Demo SHALL treat the error `SLOT_UNAVAILABLE` as the successful outcome of that step, and SHALL treat a successful Hold as a failed step.
6. THE Demo SHALL NOT contain any overlap check of its own, and SHALL rely only on the result of the Booking_Engine.

### Requirement 8: Run command

**User Story:** As a judge, I want a single command from the repository root, so that I can run the example without reading any documentation first.

#### Acceptance Criteria

1. THE Example SHALL provide an npm script named `demo` in its `package.json` that starts the Demo.
2. THE repository root `package.json` SHALL provide an npm script `dev` that starts the Demo of the Example, until a later spec replaces it with the full local runtime, and an npm script `demo:barbershop` that starts the same Demo, and the Example README SHALL state both.
3. WHEN `npm install` and then the Demo_Command run on a machine with Node 22, no AWS account, no environment variables and no network, THE Demo SHALL complete with exit code 0.
4. THE Demo_Command SHALL run the Demo through `tsx`, which the repository root SHALL declare as a development dependency pinned to an exact version (no `^` and no `~`) and record in `package-lock.json`, and the repository SHALL record the dependency in ADR 0012 in `docs/adr/` and in the ADR index according to tech.md.
5. IF the Node major version is not 22, THEN THE Demo_Command SHALL stop with a message that names the required version from `.nvmrc`.
6. WHEN the Demo runs twice in a row with the Fixed_Clock, THE Demo SHALL print identical output, except for the random Hold identifiers, Booking identifiers, Confirmation_Codes and Management_Tokens.
7. THE Demo SHALL write the Console_Email_Adapter messages to standard output and the engine log records to standard error, so that a reader can separate them.

### Requirement 9: Automated tests of the example

**User Story:** As a maintainer, I want tests that load the example and run the flow, so that CI breaks when the example or the engine drifts.

#### Acceptance Criteria

1. THE Example tests SHALL run under Vitest with the existing root configuration and SHALL use the Fixed_Clock, so that no test depends on the real time or the machine time zone.
2. THE Example tests SHALL assert that the Engine_Config is accepted by `loadConfig` and that the two rejection cases of Requirement 2.9 return `VALIDATION_ERROR`.
3. THE Example tests SHALL assert the catalog and branding consistency rules of Requirement 3.
4. THE Example tests SHALL call the Demo_Flow functions directly against the Local_Runtime, without starting a subprocess, and assert: availability is non-empty on an open day, empty on `2026-12-08`, empty on a Sunday, and excludes the Staff_Member on a Time_Off date.
5. THE Example tests SHALL assert that a Hold is not a confirmed Booking until `confirmHold` receives the code that the Capturing_Email recorded, and that a wrong code returns `UNAUTHORIZED`.
6. THE Example tests SHALL assert that reschedule and cancel succeed with the Management_Token alone, and that the released Slot is offered again after the cancellation.
7. THE Example tests SHALL assert that the multi-service Booking has consecutive blocks, and that the double booking attempt returns `SLOT_UNAVAILABLE` and leaves the availability unchanged.
8. WHEN the Fixed_Clock advances past the Hold_Duration of a Hold, THE Example tests SHALL assert that `confirmHold` returns `HOLD_EXPIRED` and that the Slot is offered again.
9. THE Example tests SHALL assert that seeding twice with the same Idempotency_Keys creates one Booking per Seed_Data appointment (Requirement 4.4).
10. THE Example tests SHALL assert that the Example sources contain no import from an adapter, the AWS SDK, a network library, or an internal path of `packages/core`, and that the Barbershop_Config contains no string that looks like a key (a match of the pattern of a Stripe or AWS key prefix), and that the root `package.json` declares `tsx` with an exact version and the ADR index lists ADR 0012.
11. WHEN the Demo_Flow functions run twice with the Fixed_Clock at the same instant, THE Example tests SHALL assert that both runs produce identical printed output once the random Hold identifiers, Booking identifiers, Confirmation_Codes and Management_Tokens are masked, that no step fails, and that the output contains `SLOT_UNAVAILABLE` and `cancelled` (Requirement 8.6).
12. THE Example tests SHALL pass with `npm test`, `npm run lint`, `npm run typecheck` and `npm run format:check` on the root.

### Requirement 10: Documentation and changelog

**User Story:** As a developer adapting the example, I want a short README that explains how to run it and what to change, so that I can fork it for my own client.

#### Acceptance Criteria

1. THE Example README SHALL be written in English and SHALL state what the example shows, the required Node version, and the exact commands to install and run the Demo.
2. THE Example README SHALL show an excerpt of the expected Demo output covering the Hold, the confirmation, the multi-service booking and the `SLOT_UNAVAILABLE` rejection.
3. THE Example README SHALL list the files to edit to adapt the example (Barbershop_Config, Catalog_Presentation, Branding, Seed_Data) and state that engine code is not edited.
4. THE Example README SHALL document the environment variables `BOOKBONE_DEMO_CLOCK` and `BOOKBONE_OWNER_API_KEY`, and state that neither is required.
5. THE Example README SHALL state that the display price is informational, that the engine does not charge or hold deposits, and that classes and tables belong to other examples.
6. THE Example README SHALL link to the booking invariants and to the ADRs 0001, 0004 and 0007.
7. WHEN the Example is added, THE repository SHALL add an entry under `[Unreleased]` in `CHANGELOG.md` that describes the barbershop example and the root workspace change, and the root `README.md` SHALL link to the Example.
