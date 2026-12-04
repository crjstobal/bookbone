# Requirements Document

## Introduction

A second example application on the Bookbone skeleton: "Atlas Strategy Studio", a fictional strategy-consulting studio in `America/Los_Angeles`. It sits in `examples/consultant` and uses the services booking model. Together with `examples/barbershop` it gives the repository two distinct applications (different business, time zone, services, staff, branding and demo story) built from the same engine. No change to `packages/core` or `packages/mcp` is allowed.

## Glossary

- **Consultant_Example**: The package `examples/consultant` (`@bookbone/example-consultant`).
- **Engine**: The booking engine exported by `@bookbone/core`.
- **Config_Module**: `src/bookbone.config.ts`, exporting `engineConfig`, `catalogPresentation` and `branding`.
- **Seed_Module**: `src/seed.ts`, exporting `seedDemo(engine, ownerCredential)`.
- **Demo_Flow**: The callable `runDemoFlow(runtime)` in `src/demo-flow.ts`, started by `src/demo.ts`.
- **Demo_Instant**: The fixed clock instant `2026-12-07T09:00:00.000Z`, which is Monday 01:00 PST in Los Angeles. It equals the default fixed clock of `packages/mcp`, so the seed is valid in both runtimes.
- **MCP_Server**: The server started by `packages/mcp/bin/server.ts`.

## Requirements

### Requirement 1: Consulting Business Configuration

**User Story:** As a developer, I want a distinct consulting business configuration, so that the repository shows a second application built from the same engine.

#### Acceptance Criteria

1. THE Config_Module SHALL export an `engineConfig` with business time zone `America/Los_Angeles`, staff `priya` and `tom`, and the services `intro-call` (30 minutes, buffer 0), `strategy-session` (60 minutes, buffer 15) and `workshop` (90 minutes, buffer 15).
2. THE Config_Module SHALL assign different eligible staff per service: `intro-call` to `priya` and `tom`, `strategy-session` to `priya` only, and `workshop` to `tom` only.
3. THE Config_Module SHALL define Monday to Friday working hours with a lunch gap, one holiday (`2026-12-25`), one time-off range for `tom` (`2026-12-14` to `2026-12-15`), a lead time of 240 minutes, a hold duration of 20 minutes and a cancellation deadline of 1440 minutes.
4. WHEN the Engine runs `loadConfig` with `engineConfig`, THE Engine SHALL accept the configuration.
5. THE Config_Module SHALL use fictional names and `@example.com` email addresses only, and a presentation and branding (name, tagline, colors, logo file) that differ from the barbershop.

### Requirement 2: Seed Data

**User Story:** As a hackathon judge, I want demo data that books successfully, so that the example works the moment it starts.

#### Acceptance Criteria

1. WHEN `seedDemo` runs after `loadConfig` at the Demo_Instant, THE Seed_Module SHALL book every seed appointment through `engine.bookDirect` with the owner credential and return the results.
2. THE Seed_Module SHALL place each seed appointment on a weekday after the Demo_Instant plus the lead time, inside the staff member's working hours and outside the holiday and time off.
3. IF the Engine rejects a seed appointment, THEN THE Seed_Module SHALL return the engine error code with the failing idempotency key.
4. WHEN `seedDemo` runs twice with the same idempotency keys, THE Seed_Module SHALL leave exactly one booking per seed appointment.

### Requirement 3: End-to-end Demo Flow

**User Story:** As a judge, I want a short end-to-end demo, so that I can see the booking flow with a Pacific-time story.

#### Acceptance Criteria

1. WHEN `npm run demo:consultant` runs, THE Demo_Flow SHALL load the configuration, seed the data, and book an Intro call through hold, confirmation with the emailed code, reschedule and cancel.
2. WHEN the Intro call flow ends, THE Demo_Flow SHALL book a Strategy session through hold and confirmation with the emailed code, then show that a second hold on the same consultant and time is rejected.
3. THE Demo_Flow SHALL take time only from the injected Demo_Instant clock and return a report with one result per step, without printing.
4. WHEN the Demo_Flow runs twice on fresh runtimes with the Demo_Instant, THE Demo_Flow SHALL return identical reports.
5. IF a step fails, THEN THE Demo_Flow SHALL stop and report that step as failed.

### Requirement 4: MCP Server Wiring

**User Story:** As an agent user, I want the same example over MCP, so that an AI agent can book Atlas Strategy Studio without any server change.

#### Acceptance Criteria

1. WHEN the MCP_Server starts with `--config examples/consultant/src/bookbone.config.ts` and `--seed examples/consultant/src/seed.ts`, THE MCP_Server SHALL load the Consultant_Example without any change to `packages/mcp`.
2. THE root `package.json` SHALL define the scripts `demo:consultant` and `mcp:consultant`.
3. THE Consultant_Example README SHALL show the Kiro MCP server entry for the consultant so that the user can paste it into `.kiro/settings/mcp.json`.

### Requirement 5: Repository Rules Compliance

**User Story:** As a maintainer, I want the example to follow the repository rules, so that it stays a skeleton and not a fork of the engine.

#### Acceptance Criteria

1. THE Consultant_Example SHALL import only `@bookbone/core`, relative modules inside the example and non-network `node:` built-ins.
2. THE Consultant_Example SHALL declare `@bookbone/core` at the exact version of `packages/core` as its only dependency, and the change SHALL add no new dependency.
3. THE Consultant_Example SHALL contain no engine logic and no import from `examples/barbershop`.
4. THE change SHALL leave `packages/core` and `packages/mcp` unmodified.
5. WHEN the change is complete, THE CHANGELOG SHALL list the example under `[Unreleased]` and THE root README SHALL link both examples as two applications.
