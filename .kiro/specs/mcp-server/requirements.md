# Requirements Document

## Introduction

This spec defines `packages/mcp`, the local MCP server of Bookbone. It exposes the booking engine of `packages/core` (spec `booking-engine-core`) to AI agents over stdio, for the **services** booking model. Per product.md, agents are first-class users: anything a customer can do on the web page, an agent can do through MCP. Per structure.md, `packages/mcp` holds the MCP server and the shared tool schemas, and is created by its own spec. This is that spec.

The goal is that a judge can start the server against `examples/barbershop` with no AWS account, no keys and no network, connect an MCP client such as Kiro, and book through it.

The tools follow `.kiro/steering/mcp-tools.md` (two tool sets, snake_case verb-first names, structured errors, times with a business time zone, API key from the environment) and ADRs 0002, 0004, 0006, 0007 and 0008.

Facts about the repository that shape these requirements:

- The Booking_Engine facade exposes `loadConfig`, `getAvailability`, `createHold`, `confirmHold`, `bookDirect`, `cancel` and `reschedule`. Every operation takes `unknown` input, validates it, rejects unknown fields, and returns a `Result` with a stable error code. Every mutation requires an `idempotencyKey`.
- The Booking_Engine has no operation that lists the catalog and no operation that reads the status of a Booking or Hold. The server therefore keeps the `EngineConfig` it loaded at startup to answer catalog questions. A status tool is not possible without a change to `packages/core` and is out of scope for v1.
- The engine's `confirmHold` returns the Management_Token only in the confirming response. On an idempotent replay it returns `managementTokenAlreadyIssued: true` and no token.
- The engine's `cancel` and `reschedule` accept a Management_Token (Booking), a Confirmation_Code (Hold only, for cancel) or the Owner_Credential. A Management_Token never cancels a Hold.
- `ConsoleEmailAdapter` from `@bookbone/core` writes to standard output. On a stdio MCP server standard output carries the protocol, so the server must not use that adapter. It uses its own email adapter that writes to standard error.
- The `examples/barbershop` architecture test allows the example to import only `@bookbone/core`. The server therefore cannot be started from a file inside the example that imports `@bookbone/mcp`. The server loads the example configuration by file path instead.
- Everything the server needs is already exported by `@bookbone/core`: `createEngine`, `MemoryStorageAdapter`, the `BookingEngine`, `ClockPort`, `EmailPort`, `EngineConfig` and result types. No change to `packages/core` is required.

Out of scope: HTTP transport, remote or hosted MCP, WebMCP, OAuth, the web UI, DynamoDB, classes, tables, deposits, payments, SMS, multi-tenancy, a booking status tool, and any change to `packages/core`. The choice of MCP SDK is a design-phase decision and needs an ADR (tech.md).

## Glossary

- **MCP_Server**: The process started from `packages/mcp` that speaks the Model Context Protocol over stdio and exposes the tools of this spec.
- **MCP_Client**: Any program that connects to the MCP_Server, for example Kiro, on behalf of an AI agent.
- **Agent**: The AI model that calls tools through an MCP_Client.
- **Customer**: The person the Agent books for. Identified by name and email.
- **Owner**: The business owner, who holds the Owner_Key.
- **Booking_Engine**: The engine created by `createEngine` from `@bookbone/core`.
- **Tool_Definition**: One entry of the Tool_Registry: tool name, description, input schema, output schema, and whether the tool is public or owner-only.
- **Tool_Registry**: The single module in `packages/mcp` that holds every Tool_Definition. It does not import any MCP SDK.
- **Public_Tool**: A tool that needs no Owner_Key: `list_services`, `get_availability`, `create_booking`, `confirm_booking`, `cancel_booking`, `reschedule_booking`.
- **Owner_Tool**: A tool that needs the Owner_Key: `book_as_owner`, `confirm_hold_as_owner`, `cancel_as_owner`, `reschedule_as_owner`.
- **Owner_Key**: The secret read from the environment variable `BOOKBONE_OWNER_API_KEY`. The Booking_Engine receives it as its Owner_Credential.
- **Strict_Validation**: Validation of tool input against the Tool_Definition schema that rejects missing required fields, wrong types, out-of-range values and unknown fields, before any call to the Booking_Engine.
- **Tool_Error**: The structured error result of a tool call. It has a stable `code`, a `message`, optional `details`, and a `nextStep` instruction for the Agent.
- **Engine_Error_Code**: One of the `BookingErrorCode` values of `@bookbone/core`: `SLOT_UNAVAILABLE`, `HOLD_EXPIRED`, `INSUFFICIENT_LEAD_TIME`, `IDEMPOTENCY_KEY_CONFLICT`, `ATTEMPT_LIMIT_REACHED`, `DEADLINE_PASSED`, `UNAUTHORIZED`, `VALIDATION_ERROR`, `LOCAL_TIME_NONEXISTENT`, `LOCAL_TIME_AMBIGUOUS`.
- **Local_Runtime**: The wiring of the MCP_Server for local use: `MemoryStorageAdapter`, a Clock_Port implementation, the Stderr_Email adapter, and the Booking_Engine.
- **Stderr_Email**: The `EmailPort` implementation of `packages/mcp` that writes each message to standard error and never to standard output. It stands in for the Customer's inbox.
- **Outbox_File**: The optional file named by the environment variable `BOOKBONE_MCP_OUTBOX_FILE`, to which the Stderr_Email also appends each message.
- **Config_Module**: A TypeScript module, given by file path, that exports `engineConfig` (an `EngineConfig`) and may export `catalogPresentation` (display names, descriptions and prices keyed by service and staff identifier).
- **Seed_Module**: A TypeScript module, given by file path, that exports `seedDemo(engine, ownerCredential)`, as `examples/barbershop/src/seed.ts` does.
- **Business_Time_Zone**: The IANA time zone name of the business, for example `Europe/Madrid`.
- **Local_DateTime**: A date and time of day in the Business_Time_Zone, with or without a UTC offset.
- **Service_Sequence**, **Slot**, **Hold**, **Booking**, **Confirmation_Code**, **Management_Token**, **Owner_Credential**, **Idempotency_Key**, **Clock_Port**, **Email_Port**, **Hold_Duration**: As defined in the glossary of the `booking-engine-core` spec.

## Requirements

### Requirement 1: Package structure and SDK independence

**User Story:** As a developer forking Bookbone, I want the MCP server in its own package with the tool definitions separated from any SDK, so that the WebMCP adapter and later transports can reuse the same schemas.

#### Acceptance Criteria

1. THE MCP_Server package SHALL live in `packages/mcp` as the private npm workspace `@bookbone/mcp`, and SHALL declare `@bookbone/core` with the exact version of the core package as a dependency.
2. THE Tool_Registry SHALL define every Tool_Definition (name, description, input schema, output schema, public or owner-only) in one module that imports neither an MCP SDK nor `@bookbone/core` runtime code.
3. THE Tool_Registry SHALL express each input schema and output schema as plain JSON Schema data, and SHALL provide a Strict_Validation function for each input schema, so that an MCP SDK, the future WebMCP adapter and the tests all consume the same definitions.
4. THE MCP_Server SHALL be the only module group of `packages/mcp` that imports an MCP SDK.
5. WHEN a new dependency is added to `packages/mcp`, THE package SHALL pin it to an exact version and SHALL record the reason in an ADR in `docs/adr/` before the dependency is used.
6. THE `packages/mcp` package SHALL import from `@bookbone/core` only symbols that its public entry point exports, and SHALL NOT import an adapter package, the AWS SDK, Stripe, or a network library.
7. THE `packages/mcp` package SHALL leave the files under `packages/core` and `examples/barbershop` unchanged.
8. IF a symbol that `packages/mcp` needs is not exported by `@bookbone/core`, THEN THE design phase SHALL list the symbol as an explicit dependency on a minimal export addition to `packages/core`, and `packages/mcp` SHALL NOT import an internal path of `packages/core`.
9. THE repository SHALL contain no empty placeholder package or folder created by this spec.

### Requirement 2: Tool naming, schemas, validation and idempotency keys

**User Story:** As an Agent, I want every tool to have a clear name, description and strict schema, so that I call it correctly and get a precise error when I do not.

#### Acceptance Criteria

1. THE Tool_Registry SHALL name the tools in snake_case with the verb first: `list_services`, `get_availability`, `create_booking`, `confirm_booking`, `cancel_booking`, `reschedule_booking`, `book_as_owner`, `confirm_hold_as_owner`, `cancel_as_owner` and `reschedule_as_owner`.
2. THE Tool_Registry SHALL give each tool a description that states what the tool does, what the tool returns, and what the Agent must tell the Customer next.
3. WHEN the MCP_Server receives a tool call, THE MCP_Server SHALL apply Strict_Validation to the input before any call to the Booking_Engine.
4. IF the input of a tool call contains a field that the input schema does not define, THEN THE MCP_Server SHALL return a Tool_Error with code `INVALID_INPUT` that names the unknown field, and SHALL NOT call the Booking_Engine.
5. IF the input of a tool call has a missing required field, a wrong type or an out-of-range value, THEN THE MCP_Server SHALL return a Tool_Error with code `INVALID_INPUT` that names each invalid field, up to 50 fields, and SHALL NOT call the Booking_Engine.
6. THE Tool_Registry SHALL declare `idempotencyKey` as a required string of 1 to 128 characters in the input schema of every mutating tool: `create_booking`, `confirm_booking`, `cancel_booking`, `reschedule_booking`, `book_as_owner`, `confirm_hold_as_owner`, `cancel_as_owner` and `reschedule_as_owner`.
7. THE description of every mutating tool SHALL tell the Agent to generate one Idempotency_Key per intended action and to reuse the same key when the Agent retries that action.
8. WHEN the Agent repeats a mutating tool call with the same Idempotency_Key and the same arguments, THE MCP_Server SHALL return the same result as the first call and SHALL create exactly one Hold or Booking.
9. IF the Agent sends a mutating tool call with an Idempotency_Key that was already used with different arguments, THEN THE MCP_Server SHALL return a Tool_Error with code `IDEMPOTENCY_KEY_CONFLICT`.
10. THE Tool_Registry SHALL declare an output schema for every tool, and THE MCP_Server SHALL return successful results whose structured content conforms to that output schema.
11. THE Tool_Registry SHALL declare every time field in an input as an ISO 8601 string, and every time field in an output as an ISO 8601 UTC instant accompanied by the Business_Time_Zone name in the same result.
12. THE MCP_Server SHALL NOT generate an Idempotency_Key on behalf of the Agent, so that a retry by the Agent always reuses a key that the Agent chose.
13. THE design phase SHALL include a short clarification of ADR 0006 that states that the MCP tools require the Idempotency_Key from the Agent and never generate one, and the design and tasks SHALL create that clarification.

### Requirement 3: Catalog and availability tools

**User Story:** As an Agent, I want to list the services and staff and find free slots, so that I can offer the Customer real options.

#### Acceptance Criteria

1. WHEN the Agent calls `list_services`, THE MCP_Server SHALL return the Business_Time_Zone, every service with its identifier, duration in minutes, buffer in minutes and eligible staff identifiers, and every staff member identifier.
2. WHERE the Config_Module exports `catalogPresentation`, THE MCP_Server SHALL include the display name, short description and display price of each service, and the display name of each staff member, in the `list_services` result.
3. WHEN the Agent calls `get_availability` with a Service_Sequence of 1 to 10 service identifiers, a start date, an end date, and optionally one staff member identifier, THE MCP_Server SHALL call `getAvailability` of the Booking_Engine and SHALL return the Slots in ascending order of start instant.
4. THE `get_availability` result SHALL list for each Slot the UTC start instant, the UTC end instant, the Business_Time_Zone, and the staff member identifier assigned to each service of the Service_Sequence in sequence order.
5. THE `get_availability` input SHALL accept an optional `limit` integer from 1 to 200 with a default of 50, and THE `get_availability` result SHALL include the total number of Slots found and a `truncated` flag that is true when the total exceeds the number of Slots returned.
6. IF the Booking_Engine rejects a `get_availability` call, THEN THE MCP_Server SHALL return a Tool_Error that carries the Engine_Error_Code and the details of the engine error.
7. THE `list_services` tool and THE `get_availability` tool SHALL change no state of the Booking_Engine and SHALL accept no Owner_Key.

### Requirement 4: Create a hold (public booking)

**User Story:** As an Agent, I want to reserve a slot for a Customer without committing them, so that I can ask them to confirm.

#### Acceptance Criteria

1. WHEN the Agent calls `create_booking` with a Service_Sequence, one staff member identifier per service, a start time, the Customer name and email, and an Idempotency_Key, THE MCP_Server SHALL call `createHold` of the Booking_Engine and SHALL return the hold identifier, the status `held`, the expiry instant in UTC, and the Business_Time_Zone.
2. THE `create_booking` result SHALL include a `nextStep` text that tells the Agent to ask the Customer for the Confirmation_Code sent to the Customer's email, to call `confirm_booking` with that code before the expiry instant, and not to guess or invent the code.
3. THE `create_booking` result and every other Public_Tool result SHALL NOT include the Confirmation_Code.
4. THE `create_booking` input SHALL accept a start time as an ISO 8601 date-time with a UTC offset or as a Local_DateTime without an offset, SHALL interpret a start time without an offset as a time in the Business_Time_Zone, and SHALL accept no Owner_Key field.
5. IF the Booking_Engine returns `SLOT_UNAVAILABLE` for `create_booking`, THEN THE MCP_Server SHALL return a Tool_Error with code `SLOT_UNAVAILABLE` that includes up to 5 alternative Slots for the same Service_Sequence, ordered by distance from the requested start, taken from `getAvailability`.
6. WHILE a Hold has not been confirmed, THE MCP_Server SHALL report the Hold in no result as a confirmed Booking.
7. THE MCP_Server SHALL include alternative Slots in the Tool_Error of `create_booking` and of `book_as_owner` only, and SHALL include no alternative Slots in the Tool_Error of any other tool.

### Requirement 5: Confirm a hold with the Customer's code

**User Story:** As a Customer, I want only my emailed code to turn a hold into a booking, so that an agent cannot commit me without my agreement.

#### Acceptance Criteria

1. WHEN the Agent calls `confirm_booking` with a hold identifier, a Confirmation_Code and an Idempotency_Key, THE MCP_Server SHALL call `confirmHold` of the Booking_Engine with that code and no Owner_Credential, and SHALL return the booking identifier and the status `confirmed`.
2. THE `confirm_booking` input schema SHALL require `confirmationCode` and SHALL define no Owner_Key field, so that no Public_Tool confirms a Hold without the Confirmation_Code.
3. WHEN `confirm_booking` confirms a Hold for the first time, THE MCP_Server SHALL include the Management_Token in that result, and SHALL include a `nextStep` text that tells the Agent to give the Management_Token to the Customer and to tell the Customer that it is needed to cancel or reschedule and cannot be shown again.
4. WHEN the Agent repeats `confirm_booking` with the same Idempotency_Key, THE MCP_Server SHALL return the booking identifier and `managementTokenAlreadyIssued: true` and SHALL omit the Management_Token.
5. IF the Confirmation_Code is wrong, THEN THE MCP_Server SHALL return a Tool_Error with code `UNAUTHORIZED` whose `nextStep` tells the Agent to ask the Customer to re-read the code from the email, and SHALL NOT reveal the stored code or the number of failed attempts.
6. IF the Booking_Engine returns `ATTEMPT_LIMIT_REACHED`, THEN THE MCP_Server SHALL return a Tool_Error with code `ATTEMPT_LIMIT_REACHED` whose `nextStep` tells the Agent to stop retrying and to tell the Customer to start a new booking.
7. IF the Booking_Engine returns `HOLD_EXPIRED`, THEN THE MCP_Server SHALL return a Tool_Error with code `HOLD_EXPIRED` whose `nextStep` tells the Agent to call `get_availability` and `create_booking` again.

### Requirement 6: Cancel and reschedule with the Management_Token

**User Story:** As a Customer, I want my agent to cancel or move my booking with the token I received, so that I do not need an account.

#### Acceptance Criteria

1. WHEN the Agent calls `cancel_booking` with a booking identifier, a Management_Token and an Idempotency_Key, THE MCP_Server SHALL call `cancel` of the Booking_Engine and SHALL return the identifier and the status `cancelled`.
2. WHEN the Agent calls `cancel_booking` with a hold identifier, a Confirmation_Code and an Idempotency_Key, THE MCP_Server SHALL call `cancel` of the Booking_Engine and SHALL return the identifier and the status `cancelled`.
3. THE `cancel_booking` input schema SHALL require exactly one of `managementToken` and `confirmationCode`, and SHALL define no Owner_Key field.
4. WHEN the Agent calls `reschedule_booking` with a booking identifier, a new start time, optionally one staff member identifier per service, a Management_Token and an Idempotency_Key, THE MCP_Server SHALL call `reschedule` of the Booking_Engine and SHALL return the booking identifier, the status `confirmed`, the new start instant in UTC, the staff assignments, and the Business_Time_Zone.
5. THE `reschedule_booking` input schema SHALL require `managementToken` and SHALL define no Owner_Key field.
6. WHEN a cancellation succeeds, THE MCP_Server SHALL make the freed slot appear in the next `get_availability` result, because the Booking_Engine releases the capacity immediately.
7. IF the Booking_Engine returns `DEADLINE_PASSED`, THEN THE MCP_Server SHALL return a Tool_Error with code `DEADLINE_PASSED` whose `details` include the limit instant in UTC and whose `nextStep` tells the Agent to tell the Customer to contact the business.
8. IF a reschedule returns `SLOT_UNAVAILABLE`, THEN THE MCP_Server SHALL return a Tool_Error with code `SLOT_UNAVAILABLE` and SHALL leave the existing Booking unchanged.
9. THE results of `cancel_booking` and `reschedule_booking` SHALL NOT include the Management_Token.

### Requirement 7: Owner tools gated by the Owner_Key

**User Story:** As the business owner, I want direct booking and override tools that only work with my key, so that an agent cannot use them unless I allow it.

#### Acceptance Criteria

1. WHEN the MCP_Server starts and the environment variable `BOOKBONE_OWNER_API_KEY` is unset or empty after trimming, THE MCP_Server SHALL register no Owner_Tool, and SHALL log to standard error that the Owner_Tools are disabled.
2. WHERE `BOOKBONE_OWNER_API_KEY` is set to a non-empty value, THE MCP_Server SHALL register the Owner_Tools `book_as_owner`, `confirm_hold_as_owner`, `cancel_as_owner` and `reschedule_as_owner`, and SHALL pass the same value to the Booking_Engine as its Owner_Credential.
3. THE input schema of each Owner_Tool SHALL require an `ownerKey` string, so that the Owner presents the key on every call.
4. WHEN an Owner_Tool is called, THE MCP_Server SHALL send the presented `ownerKey` to the Booking_Engine as the Owner_Credential, so that the Booking_Engine compares it in constant time before any effect.
5. IF the presented `ownerKey` is wrong, THEN THE MCP_Server SHALL return a Tool_Error with code `UNAUTHORIZED` and SHALL NOT reveal whether the identifier exists or what status the identifier has.
6. WHEN `book_as_owner` succeeds, THE MCP_Server SHALL return the booking identifier, the status `confirmed`, and the Management_Token in that response only, as `bookDirect` of the Booking_Engine does.
7. WHEN `confirm_hold_as_owner` succeeds, THE MCP_Server SHALL return the booking identifier and the status `confirmed`, and the Management_Token only in the confirming response.
8. THE `list_services` tool, THE `get_availability` tool and every Public_Tool SHALL work when no Owner_Key is configured.
9. THE descriptions of the Owner_Tools SHALL state that they are for the business owner and that the Agent must not use them for a Customer.
10. THE MCP_Server SHALL NOT include the Owner_Key in any result, Tool_Error, tool description or log record.
11. IF `book_as_owner` returns `SLOT_UNAVAILABLE`, THEN THE MCP_Server SHALL include up to 5 alternative Slots in the Tool_Error by the same rule as `create_booking`.
12. THE README SHALL document that an `ownerKey` passed as a tool argument passes through the Agent context, so the model provider and the MCP_Client logs can see the key, and SHALL advise the Owner to use the Owner_Tools only with an Agent and an MCP_Client that the Owner trusts.

### Requirement 8: Structured, actionable errors

**User Story:** As an Agent, I want stable error codes with next steps, so that I can recover without guessing.

#### Acceptance Criteria

1. WHEN the Booking_Engine returns an error, THE MCP_Server SHALL return a Tool_Error whose `code` equals the Engine_Error_Code, whose `message` is the engine message, and whose `details` are the engine details with secrets removed.
2. THE Tool_Error SHALL be returned as a tool result marked as an error with structured content, and THE MCP_Server SHALL NOT return a protocol-level error for a business outcome.
3. THE MCP_Server SHALL add a `nextStep` text, written for the Agent, to the Tool_Error of each Engine_Error_Code and of the codes `INVALID_INPUT` and `INTERNAL_ERROR`.
4. IF the Booking_Engine returns `LOCAL_TIME_AMBIGUOUS`, THEN THE MCP_Server SHALL return a Tool_Error with code `LOCAL_TIME_AMBIGUOUS` whose `details` include the two UTC offsets from the engine, and whose `nextStep` tells the Agent to ask the Customer which offset applies and to repeat the call with that offset in the start time.
5. IF the Booking_Engine returns `LOCAL_TIME_NONEXISTENT`, THEN THE MCP_Server SHALL return a Tool_Error with code `LOCAL_TIME_NONEXISTENT` whose `nextStep` tells the Agent that the local time does not exist because of a clock change and to propose another time.
6. IF the Booking_Engine returns `INSUFFICIENT_LEAD_TIME`, THEN THE MCP_Server SHALL return a Tool_Error whose `details` include the earliest allowed start instant in UTC.
7. IF an unexpected exception occurs while handling a tool call, THEN THE MCP_Server SHALL return a Tool_Error with code `INTERNAL_ERROR` and a fixed message, and SHALL NOT include a stack trace, a file path or the exception message in the result.
8. THE Tool_Error codes SHALL be the ten Engine_Error_Codes plus `INVALID_INPUT` and `INTERNAL_ERROR`, and THE Tool_Registry SHALL list these codes so that the set is stable and testable.
9. THE MCP_Server SHALL NOT change the Engine_Error_Code of an engine error, including `UNAUTHORIZED`.
10. THE MCP_Server SHALL map `LOCAL_TIME_AMBIGUOUS` and `LOCAL_TIME_NONEXISTENT` to Tool_Errors for every tool that accepts a start time, and SHALL NOT resolve an ambiguous or nonexistent local time by choosing an offset on behalf of the Agent.

### Requirement 9: Secrets, logging and standard output

**User Story:** As the business owner, I want secrets and customer data kept out of logs and out of the protocol stream, so that running the server is safe.

#### Acceptance Criteria

1. THE MCP_Server SHALL write nothing to standard output except Model Context Protocol messages.
2. THE MCP_Server SHALL write diagnostic log records to standard error as one JSON object per line.
3. THE MCP_Server SHALL log for each tool call only the tool name, the outcome (`ok` or the Tool_Error code) and the duration in milliseconds.
4. THE MCP_Server SHALL NOT write the Confirmation_Code, the Management_Token, the Owner_Key, a Customer name, or a full Customer email address to any diagnostic log record or Tool_Error.
5. WHERE a diagnostic log record refers to a Customer email address, THE MCP_Server SHALL write the address masked by the same rule as the Booking_Engine logger.
6. THE Stderr_Email SHALL write each message that the Booking_Engine sends to standard error, so that the person running the demo can read the Confirmation_Code as the Customer would in an inbox, and SHALL be a separate channel from the diagnostic log.
7. THE Stderr_Email SHALL NOT write to standard output, and IF writing to standard error fails, THEN THE Stderr_Email SHALL return `{ delivered: false }` with a reason and SHALL NOT throw.
8. THE MCP_Server SHALL include the Management_Token only in the result of the call that issues it, and SHALL include it in no log record, no later result and no Tool_Error.
9. THE MCP_Server SHALL NOT echo a presented Confirmation_Code, Management_Token or Owner_Key in a result or Tool_Error.
10. WHERE the environment variable `BOOKBONE_MCP_OUTBOX_FILE` is set to a non-empty value, THE Stderr_Email SHALL also append each message that the Booking_Engine sends to the Outbox_File, and SHALL NOT write that message to standard output.
11. THE MCP_Server SHALL read the Outbox_File path only from the environment variable `BOOKBONE_MCP_OUTBOX_FILE`, and SHALL accept no Outbox_File path from a command line argument, a tool argument or a Config_Module.
12. IF appending to the Outbox_File fails, THEN THE Stderr_Email SHALL report the failure through the Email_Port as `{ delivered: false }` with a reason that omits the message body, SHALL write a diagnostic log record that names only the failure kind, and SHALL NOT throw and SHALL NOT stop the MCP_Server.
13. WHEN the Outbox_File is unset, THE Stderr_Email SHALL create no file.

### Requirement 10: Local runtime and startup

**User Story:** As a judge, I want to start the server with one command and connect a client, so that I can book on the barbershop demo without accounts or keys.

#### Acceptance Criteria

1. THE MCP_Server SHALL provide a command line entry point that takes `--config <path>` (required) and `--seed <path>` (optional), and THE repository root SHALL provide the npm script `mcp:barbershop` that starts it against `examples/barbershop` through `tsx`.
2. WHEN the MCP_Server starts, THE MCP_Server SHALL import the Config_Module, build the Local_Runtime with `MemoryStorageAdapter`, the Stderr_Email and a Clock_Port, create the Booking_Engine, and call `loadConfig` with the exported `engineConfig`.
3. IF the Config_Module cannot be imported, does not export `engineConfig`, or `loadConfig` returns an error, THEN THE MCP_Server SHALL write a message to standard error that names the cause and SHALL exit with a non-zero code before it accepts any tool call.
4. WHERE `--seed <path>` is given, THE MCP_Server SHALL import the Seed_Module and call `seedDemo` with the Booking_Engine and the Owner_Credential after `loadConfig`, and IF `seedDemo` returns an error, THEN THE MCP_Server SHALL write the error to standard error and SHALL exit with a non-zero code.
5. WHERE `--seed <path>` is given and no Owner_Key is configured, THE MCP_Server SHALL seed with a random 128-bit credential generated for that run, and SHALL NOT print that credential.
6. THE MCP_Server SHALL use the Fixed_Clock instant `2026-12-07T09:00:00.000Z` unless the environment variable `BOOKBONE_DEMO_CLOCK` equals `system`, in which case THE MCP_Server SHALL use the machine clock, with the same meaning as in `examples/barbershop`. The fixed instant is hardcoded in `packages/mcp` for v1 and is not read from the Config_Module.
7. THE MCP_Server SHALL open no network connection and SHALL read no cloud credential, and THE MCP_Server SHALL start with no environment variable set.
8. WHILE the MCP_Server runs, THE MCP_Server SHALL keep Booking state in memory only, so that a restart returns the Booking_Engine to the seeded state.
9. WHEN the MCP_Client closes the stdio connection, THE MCP_Server SHALL exit with code 0.
10. THE MCP_Server SHALL keep the Booking_Engine invariants through the tools: the MCP_Server SHALL call only the public operations of the Booking_Engine and SHALL NOT read or write the Storage_Port directly.

### Requirement 11: Automated tests

**User Story:** As a maintainer, I want tests that drive the tools the way an agent does, so that the invariants are proven through the MCP layer.

#### Acceptance Criteria

1. THE `packages/mcp` tests SHALL run with Vitest under `npm test`, with a fixed clock and no network, no AWS credential and no machine time zone dependency.
2. THE `packages/mcp` tests SHALL include an in-process test in which an MCP_Client and the MCP_Server exchange messages through the `examples/barbershop` configuration and seed, with the real Booking_Engine, `MemoryStorageAdapter` and a capturing email.
3. THE in-process test SHALL cover this journey end to end: `list_services`, `get_availability`, `create_booking`, reading the Confirmation_Code from the captured email, `confirm_booking`, `reschedule_booking`, `cancel_booking`, and a new `get_availability` that shows the freed slot.
4. THE in-process test SHALL show that no result of a Public_Tool contains the Confirmation_Code or the Owner_Key, and that the Management_Token appears only in the result of the confirming call.
5. THE in-process test SHALL show that two `create_booking` calls for the same slot, started with `Promise.all`, produce exactly one `held` result and one `SLOT_UNAVAILABLE` Tool_Error.
6. THE in-process test SHALL show that repeating `create_booking` with the same Idempotency_Key and arguments creates exactly one Hold, and that a different payload with the same key returns `IDEMPOTENCY_KEY_CONFLICT`.
7. THE in-process test SHALL show that a Hold that the Agent has not confirmed does not block a later confirmed Booking after its expiry, using the fixed clock advanced past the Hold_Duration, and that `confirm_booking` on that Hold returns `HOLD_EXPIRED`.
8. THE in-process test SHALL show that a start time inside a fall-back overlap returns `LOCAL_TIME_AMBIGUOUS` with two offsets, and that a start time inside a spring-forward gap returns `LOCAL_TIME_NONEXISTENT`, for a Config_Module in a DST time zone.
9. THE in-process test SHALL show that with no Owner_Key configured the tool list contains no Owner_Tool, and that with an Owner_Key configured a wrong `ownerKey` returns `UNAUTHORIZED` and the right `ownerKey` books directly.
10. THE `packages/mcp` tests SHALL include a Strict_Validation test for every input schema that sends one unknown field and receives `INVALID_INPUT`, and a test that every Tool_Definition has a description, an input schema, an output schema and a snake_case verb-first name.
11. THE `packages/mcp` tests SHALL include one process-level smoke test that starts the command line entry point as a child process over stdio, lists the tools, and asserts that standard output contains only protocol messages and that the captured email appears on standard error.
12. WHERE the design identifies a pure function of the Tool_Registry or of the error mapping whose behavior varies meaningfully with input, THE `packages/mcp` tests SHALL cover that function with a fast-check property test with at least 100 runs.
13. THE `packages/mcp` tests SHALL NOT remove or weaken any existing test in `packages/core` or `examples/barbershop`.

### Requirement 12: Documentation for connecting a client

**User Story:** As a judge or developer, I want a README that shows how to connect a client to the barbershop demo, so that I can book through an agent within minutes.

#### Acceptance Criteria

1. THE `packages/mcp` package SHALL contain a README that explains what the MCP_Server is, how to start it with `npm run mcp:barbershop`, and the list of tools split into Public_Tools and Owner_Tools with one line each.
2. THE README SHALL contain a Kiro MCP configuration example in the format of `.kiro/settings/mcp.json` that starts the MCP_Server for the barbershop demo with `npx tsx`, and SHALL use only a placeholder value for `BOOKBONE_OWNER_API_KEY`.
3. THE README SHALL explain that the Confirmation_Code appears on the standard error of the MCP_Server, show where an MCP_Client displays that stream, and explain that the Agent never sees the code and must ask the Customer for it.
4. THE README SHALL list the environment variables `BOOKBONE_OWNER_API_KEY`, `BOOKBONE_DEMO_CLOCK` and `BOOKBONE_MCP_OUTBOX_FILE`, state that none is required, explain that `BOOKBONE_MCP_OUTBOX_FILE` also appends each demo email, including the Confirmation_Code, to a file, and warn that the fixed clock date is 2026-12-07 and that the seed appointments use December 2026.
5. THE README SHALL contain one example conversation of an Agent booking a haircut through `create_booking` and `confirm_booking` with the tool names and the `nextStep` guidance.
6. THE repository SHALL add an entry under `[Unreleased]` in `CHANGELOG.md` and a link to the README from the root `README.md`.
7. THE repository SHALL add the ADR for the chosen MCP SDK, and any other dependency of `packages/mcp`, to `docs/adr/` and to the ADR index, and SHALL add the ADR 0006 clarification of requirement 2.13.
