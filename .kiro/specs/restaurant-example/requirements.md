# Requirements Document

## Introduction

This feature adds `examples/restaurant`, a third example application for Bookbone: "Nori Dining", a fictional restaurant in Tokyo. It demonstrates the "tables" booking model from `product.md` using the existing engine only. Each table is a resource (a `staff` entry with capacity 1 in `EngineConfig`) and each party size is a service. The example changes neither `packages/core` nor `packages/mcp`, imports nothing from other examples, and adds no third-party dependency. The mapping is partial: the engine stores only the customer name and email, so per-booking notes, deposits, table combining and seat-level capacity are not available.

## Glossary

- **Restaurant_Example**: The package `examples/restaurant` (`@bookbone/example-restaurant`).
- **Engine_Config**: The `EngineConfig` object exported as `engineConfig` by Restaurant_Example.
- **Table**: A resource modelled as a staff entry with capacity 1. Tables `t1` to `t4` seat 2, `t5` and `t6` seat 4, `t7` seats 6, `t8` seats 8.
- **Party_Service**: A service that represents a party size: `party-of-2`, `party-of-4` or `party-of-6`.
- **Demo_Instant**: The shared fixed clock instant 2026-12-07T09:00:00Z, which is Monday 18:00 in Tokyo.
- **Demo_Flow**: The scripted sequence run by `runDemoFlow` and printed by `npm run demo:restaurant`.
- **Seed**: The appointments booked by `seedDemo` through `engine.bookDirect` with the owner credential.
- **MCP_Server**: The `@bookbone/mcp` command line server, started with `--config` and `--seed`.
- **Limitations_Notice**: Text in the design and README that lists what the mapping does not do.

## Requirements

### Requirement 1: Tables configuration

**User Story:** As a developer adapting the kit for a restaurant, I want a ready tables configuration, so that I can see how party sizes and tables map onto the engine.

#### Acceptance Criteria

1. THE Engine_Config SHALL define eight Tables with capacity 1 and the IANA time zone `Asia/Tokyo`.
2. THE Engine_Config SHALL define `party-of-2` (90 minutes, 15 minutes buffer, eligible Tables `t1` to `t6`), `party-of-4` (105 minutes, 15 minutes buffer, eligible Tables `t5`, `t6`, `t7`) and `party-of-6` (120 minutes, 15 minutes buffer, eligible Tables `t7`, `t8`).
3. THE Engine_Config SHALL define working hours for every Table on Tuesday to Sunday as two intervals, 11:30 to 14:30 and 17:30 to 22:00, with no interval on Monday.
4. THE Engine_Config SHALL define one holiday date, a minimum lead time of 120 minutes, a hold duration of 15 minutes and a cancellation cutoff of 240 minutes.
5. WHEN `engine.loadConfig` receives the Engine_Config, THE Restaurant_Example SHALL receive an `ok` result.
6. THE Restaurant_Example SHALL export presentation data with display names such as "Table 3 (window, seats 2)", a seat count per Table, a party-size label per Party_Service, and branding with its own palette and a `logo.svg` file, as siblings of `engineConfig` and not nested inside it.

### Requirement 2: Seed data and table fallback

**User Story:** As a developer evaluating the kit, I want seed data that exercises the table fallback, so that I can see a party of 2 placed on a 4-top only when the 2-tops are taken.

#### Acceptance Criteria

1. WHEN `seedDemo` runs against an engine loaded with the Engine_Config, THE Restaurant_Example SHALL book every Seed appointment through `engine.bookDirect` and return an `ok` result.
2. THE Seed SHALL use only local start times in `Asia/Tokyo` on Tuesday 2026-12-08 or later, inside the service periods, outside the holiday and at least 120 minutes after the Demo_Instant.
3. THE Seed SHALL book Tables `t1` to `t4` for `party-of-2` at one shared slot.
4. WHEN a party of 2 requests availability for the shared slot, THE Restaurant_Example SHALL offer only Tables `t5` and `t6` for that slot.
5. WHEN a party of 2 requests availability for a slot where `t1` to `t4` are free, THE Restaurant_Example SHALL offer `t1` to `t4`.
6. WHEN `seedDemo` runs twice on the same engine, THE Restaurant_Example SHALL keep one booking per Seed appointment.
7. IF the engine rejects a Seed appointment, THEN THE Restaurant_Example SHALL return the engine error with the idempotency key of that appointment in `details`.

### Requirement 3: Runnable demo

**User Story:** As a hackathon judge, I want a runnable restaurant demo, so that I can watch the full booking lifecycle for tables.

#### Acceptance Criteria

1. WHEN `npm run demo:restaurant` runs, THE Demo_Flow SHALL show availability for a party of 4 on one day, a hold on a Table, confirmation with the emailed code, the Management_Token, a reschedule and a cancellation.
2. WHEN a second party requests the Table held or booked by the first party for the same slot, THE Demo_Flow SHALL show the rejection code `SLOT_UNAVAILABLE`.
3. THE Demo_Flow SHALL show that a party of 2 is offered the 4-tops for the Seed slot where `t1` to `t4` are booked.
4. WHEN the Demo_Flow runs twice with the default fixed clock, THE Restaurant_Example SHALL produce identical step titles, outcomes and detail text apart from the owner credential and generated codes.
5. THE Demo_Flow SHALL use only local times in `Asia/Tokyo` on Tuesday 2026-12-08 or later.
6. WHEN the environment variable `BOOKBONE_DEMO_CLOCK` is `system`, THE Restaurant_Example SHALL use the system clock, and otherwise THE Restaurant_Example SHALL use the Demo_Instant.

### Requirement 4: MCP wiring and isolation

**User Story:** As an AI agent operator, I want the example to work over MCP unchanged, so that agents can book tables the same way customers do.

#### Acceptance Criteria

1. THE Restaurant_Example SHALL export `engineConfig`, `catalogPresentation` and `seedDemo(engine, ownerCredential)` from the files passed to the MCP_Server as `--config` and `--seed`.
2. THE Restaurant_Example SHALL add the root scripts `demo:restaurant` and `mcp:restaurant` to the root `package.json`, mirroring `demo:consultant` and `mcp:consultant`.
3. THE Restaurant_Example SHALL add no change to `packages/core`, `packages/mcp`, `examples/barbershop` or `examples/consultant`.

### Requirement 5: Repository rules and honesty about limits

**User Story:** As a maintainer, I want the example to follow the repository rules and state its limits, so that readers are not misled about what the engine supports.

#### Acceptance Criteria

1. THE Restaurant_Example SHALL import only `@bookbone/core`, relative modules and node built-ins that open no network connection.
2. THE Restaurant_Example SHALL declare `@bookbone/core` as its only dependency, with no new third-party dependency.
3. THE Restaurant_Example SHALL use only fictional customers with `example.com` email addresses and contain no secret.
4. THE Limitations_Notice SHALL state that the mapping has no per-booking notes such as allergies or vegan requests, no deposit, no combining of tables and no seat-level capacity, and that the engine stores only the customer name and email.
5. THE Restaurant_Example README SHALL show the `bookbone-restaurant` MCP server entry in the same shape as the barbershop entry in `.kiro/settings/mcp.json`.
6. THE root README SHALL list three examples and state that barbershop and consultant demonstrate services with staff, restaurant demonstrates tables expressed as resources, and the classes model is not built.
7. THE `CHANGELOG.md` SHALL list the restaurant example and the two root scripts under `[Unreleased]`.
