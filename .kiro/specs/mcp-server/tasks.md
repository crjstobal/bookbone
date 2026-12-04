# Implementation Plan: MCP Server

## Overview

This plan implements `packages/mcp` in TypeScript, following the approved design. It does not touch `packages/core` or `examples/barbershop`. The order is: the ADRs first (tech.md requires an ADR before a new dependency, and Requirement 2.13 asks for the ADR 0006 clarification), then the package scaffold and root wiring, then the SDK-independent modules (validation, Tool_Registry, error mapping), then the Stderr_Email adapter and the logger, then the runtime and the config loader, then the dispatcher, the SDK binding and the CLI, then the cross-module tests, the architecture test, the README, and the CHANGELOG.

The server contains no booking logic. Every rule comes from the public API of `@bookbone/core`. If a symbol the package needs is not exported by `@bookbone/core`, stop and report it as a dependency on a small export addition to `packages/core` (Requirement 1.8). Do not import an internal path and do not edit `packages/core`.

Only `tool-binding`-side code (`mcp-binding.ts`, and `cli.ts` through it) imports `@modelcontextprotocol/server`. The Tool_Registry and `validation.ts` import no MCP SDK and no `@bookbone/core` runtime code (Requirement 1.2, 1.4).

The three fast-check properties from the design are their own sub-tasks, placed next to the code they check (Property 1 sits under `test/` because it needs the in-process server). Each uses `numRuns: 100` or more and carries the tag `Feature: mcp-server, Property N: <title>`. Tests use a fixed clock and never read the system clock, the network or the machine time zone.

## Tasks

- [x] 1. ADRs for the MCP SDK dependency and the idempotency clarification
  - [x] 1.1 Create ADR 0013
    - Create `docs/adr/0013-mcp-typescript-sdk-v2.md` with the exact text from the design section "ADR 0013 (new)": Status `Accepted`, Context, Decision, Consequences. Follow the format of ADRs 0001 to 0012.
    - Before writing, run `npm view @modelcontextprotocol/server version engines` and `npm view @modelcontextprotocol/client version` to confirm that `2.4.0` still exists and is the version to pin. If the registry disagrees with the design, report it instead of silently changing the version.
    - _Requirements: 1.5, 12.7_
  - [x] 1.2 Add ADR 0013 to the ADR index
    - Add the row `[0013](0013-mcp-typescript-sdk-v2.md) | MCP TypeScript SDK v2 (@modelcontextprotocol/server) | Accepted` to the table in `docs/adr/README.md`, keeping the column alignment of the existing rows (run Prettier on the file).
    - _Requirements: 1.5, 12.7_
  - [x] 1.3 Append the ADR 0006 clarification
    - Append the section `## Clarification (packages/mcp)` from the design to `docs/adr/0006-idempotency-keys.md`, with the exact text given there. Do not change the existing sections and do not create a new ADR number.
    - _Requirements: 2.12, 2.13, 12.7_

- [x] 2. Package scaffold and root wiring
  - [x] 2.1 Create the `packages/mcp` scaffold
    - Create `packages/mcp/package.json`: name `@bookbone/mcp`, private, `"type": "module"`, `main` and `types` pointing at `./src/cli.ts` as `packages/core` does for its entry, dependencies `@bookbone/core` (exact version read from `packages/core/package.json`, do not guess) and `@modelcontextprotocol/server` `2.4.0`, devDependency `@modelcontextprotocol/client` `2.4.0`. Every version is exact, with no `^` or `~`. Add no other dependency, and do not add `zod` or `ajv` directly.
    - Create `packages/mcp/tsconfig.json` extending `../../tsconfig.base.json` and including `src/**/*.ts`, `test/**/*.ts` and `bin/**/*.ts`.
    - Do not create empty placeholder folders. Each later task creates the files it needs.
    - _Requirements: 1.1, 1.5, 1.9_
  - [x] 2.2 Update the root `package.json` and the lockfile
    - Add the script `"mcp:barbershop": "tsx packages/mcp/bin/server.ts --config examples/barbershop/src/bookbone.config.ts --seed examples/barbershop/src/seed.ts"`. The `workspaces` entry `packages/*` already covers the new package, so do not change it.
    - Run `npm install` to update `package-lock.json`. Confirm the diff only adds the `@bookbone/mcp` workspace entry and the entries of the two SDK packages and their transitive dependencies, that every new version is exact, and that `packages/core` and `examples/barbershop` are unchanged.
    - _Requirements: 1.1, 1.5, 1.7, 10.1_
  - [x] 2.3 Update the root `tsconfig.json` and confirm the Vitest includes
    - Add `packages/*/bin/**/*.ts` to the `include` of the root `tsconfig.json`. The existing `packages/*/src/**` and `packages/*/test/**` patterns already cover the rest.
    - Confirm `vitest.config.ts` already includes `packages/*/src/**/*.test.ts` and `packages/*/test/**/*.test.ts`, which match every test file in this plan including `*.property.test.ts`. Leave `eslint.config.js` and `vitest.config.ts` unchanged unless a pattern is actually missing.
    - _Requirements: 11.1_

- [x] 3. Tool_Registry and Strict_Validation
  - [x] 3.1 Implement the validation helpers
    - Create `packages/mcp/src/validation.ts` with the shared primitives from the design (`requireString`, `requireIdempotencyKey`, `rejectUnknownFields`, `collect`), modeled on the shape of the `Collector` in `packages/core/src/domain/validation.ts` without importing it. A failure returns up to 50 `{ field, reason }` entries. An unknown field gets the reason `UNKNOWN_FIELD`. `idempotencyKey` is a string of 1 to 128 characters. Time fields are ISO 8601 strings.
    - Import no MCP SDK and no `@bookbone/core` runtime code.
    - _Requirements: 1.2, 1.3, 2.3, 2.4, 2.5, 2.6, 2.11_
  - [x] 3.2 Implement the Tool_Registry
    - Create `packages/mcp/src/tool-registry.ts` with `ToolErrorCode`, `JsonSchemaDoc`, `StrictValidationResult`, `ToolDefinition`, `TOOL_REGISTRY` (the ten tools of Requirement 2.1) and `TOOL_ERROR_CODES` (the ten engine codes plus `INVALID_INPUT` and `INTERNAL_ERROR`).
    - For each tool, write plain JSON Schema documents for the input and the output, a hand-written `validate` that uses `validation.ts`, `kind` (`public` or `owner`), `mutates`, and `includesAlternativeSlots` (true only for `create_booking` and `book_as_owner`). Every input schema has `additionalProperties: false`. Every mutating tool requires `idempotencyKey` (string, 1 to 128). Every Owner_Tool requires `ownerKey` (string, minimum length 1). `confirm_booking` requires `confirmationCode`. `cancel_booking` requires exactly one of `managementToken` and `confirmationCode`. `reschedule_booking` requires `managementToken`. No Public_Tool schema has an Owner_Key field. `get_availability` accepts 1 to 10 service identifiers, an optional staff identifier and an optional `limit` of 1 to 200 (default 50). Output schemas use `{ "type": "string", "format": "date-time" }` for UTC instants with a sibling `businessTimeZone`.
    - Write each description with what the tool does, what it returns and what the Agent tells the Customer next. Mutating descriptions tell the Agent to generate one Idempotency_Key per intended action and reuse it on retry. Owner_Tool descriptions state they are for the business owner and must not be used for a Customer. The `create_booking` and `confirm_booking` descriptions must not claim the Agent can see the Confirmation_Code.
    - Import no MCP SDK and no `@bookbone/core` runtime code (type-only imports are allowed if needed, but prefer none).
    - _Requirements: 1.2, 1.3, 2.1, 2.2, 2.6, 2.7, 2.10, 2.11, 3.3, 3.5, 3.7, 4.4, 5.2, 6.3, 6.5, 7.3, 7.9, 8.8_
  - [x] 3.3 Write unit tests for the registry and validation
    - Create `packages/mcp/src/tool-registry.test.ts` and `packages/mcp/src/validation.test.ts`. Assert: every Tool_Definition has a non-empty description, an input schema, an output schema and a snake_case verb-first name; the registry has exactly the ten required names; every mutating tool requires `idempotencyKey` in schema and in `validate`; Owner_Tools require `ownerKey` and Public_Tools define none; `TOOL_ERROR_CODES` is the stable twelve-code set; for every tool, sending one unknown field returns `INVALID_INPUT`-bound failure naming that field; a missing required field, a wrong type and an out-of-range value are each rejected with the field named; more than 50 invalid fields are reported as 50.
    - Keep the JSON Schema and `validate` from drifting: for each tool, assert that every property in `inputSchema.required` is rejected by `validate` when missing.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.10, 11.10_
  - [x] 3.4 Write property test for strict unknown-field rejection
    - **Property 2: Strict schemas reject unknown fields**
    - Create `packages/mcp/src/validation.property.test.ts`. For each of the ten tools, build a minimal valid input with a hand-written `fc.record` generator and add one field whose name is not in the schema (generate the name with `fc.string` filtered against the schema's property names, the value with `fc.anything()`). Assert `validate` fails and `invalidFields` has an entry for that field with reason `UNKNOWN_FIELD`. Use `numRuns: 100` or more in total.
    - **Validates: Requirements 2.4, 1.3**

- [x] 4. Error mapping with nextStep
  - [x] 4.1 Implement the error mapper
    - Create `packages/mcp/src/error-mapping.ts` with `ToolError`, `AlternativeSlot`, `mapEngineError`, `invalidInputError` and `internalError`, as in the design. `mapEngineError` has one `switch` arm per `BookingErrorCode` with no `default`, so TypeScript's exhaustiveness check enforces totality. It keeps the engine `code` and `message` unchanged, copies `details` with secrets removed, and adds a non-empty `nextStep` written for the Agent.
    - Arm requirements: `UNAUTHORIZED` has a `nextStep` to ask the Customer to re-read the code and reveals no stored code or attempt count; `ATTEMPT_LIMIT_REACHED` tells the Agent to stop retrying and ask the Customer to start a new booking; `HOLD_EXPIRED` tells the Agent to call `get_availability` and `create_booking` again; `DEADLINE_PASSED` keeps the `limit` instant in UTC in `details` and tells the Agent to tell the Customer to contact the business; `INSUFFICIENT_LEAD_TIME` keeps `earliestStart`; `LOCAL_TIME_AMBIGUOUS` copies `offsets` verbatim and tells the Agent to ask which offset applies and repeat the call with that offset; `LOCAL_TIME_NONEXISTENT` explains the clock change and asks for another time. `invalidInputError` names each invalid field (up to 50). `internalError` has a fixed message with no stack, path or exception text.
    - Import `@bookbone/core` types only through its public entry point.
    - _Requirements: 1.6, 5.5, 5.6, 5.7, 6.7, 6.8, 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10_
  - [x] 4.2 Write unit tests for the error mapper
    - Create `packages/mcp/src/error-mapping.test.ts`: one example per `BookingErrorCode` plus `INVALID_INPUT` and `INTERNAL_ERROR`, asserting the code is unchanged, the `nextStep` text is the specific one required above, `details` carry `offsets`, `earliestStart` and `limit` where applicable, `UNAUTHORIZED` reveals nothing beyond the code, and `internalError()` contains no stack-like text.
    - _Requirements: 5.5, 5.6, 5.7, 6.7, 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 8.9_
  - [x] 4.3 Write property test for total error mapping
    - **Property 3: The error mapping is total and label-stable over the engine's error codes**
    - Create `packages/mcp/src/error-mapping.property.test.ts`. Generate one of the ten `BookingErrorCode` values with `fc.constantFrom`, paired with a per-code `details` shape (two-element string array for `offsets`, string for `earliestStart` and `limit`, `fc.dictionary(fc.string(), fc.jsonValue())` otherwise) and a generated message. Assert `mapEngineError(...)` does not throw, returns the same `code`, and has a non-empty `nextStep`. Use `numRuns: 100` or more.
    - **Validates: Requirements 8.1, 8.3, 8.4, 8.5, 8.6, 8.8, 8.9, 8.10**

- [x] 5. Stderr_Email adapter and logging
  - [x] 5.1 Implement the Stderr_Email adapter
    - Create `packages/mcp/src/stderr-email.ts` with `StderrEmailOptions` and `StderrEmail implements EmailPort`. `send` writes one formatted message (`[bookbone-demo-email] to=<address> subject=<subject>` then the body) to the injected stream (default `process.stderr`) and never to `process.stdout`. When `outboxFilePath` is set, it also appends the same message with `node:fs/promises` `appendFile`; when it is unset, it creates no file. The outbox path comes only from the constructor option, which `runtime.ts` fills from `BOOKBONE_MCP_OUTBOX_FILE` and from nothing else.
    - A stream or file failure is caught: `send` resolves `{ delivered: false, reason }` where the reason names only the failure kind and omits the message body, reports the kind through `logFailure`, and never throws.
    - _Requirements: 9.1, 9.6, 9.7, 9.10, 9.11, 9.12, 9.13_
  - [x] 5.2 Implement the logger
    - Create `packages/mcp/src/logging.ts` with `ToolCallLogEntry`, `logToolCall`, `logStartup` and `logFailure`. Each writes one JSON object per line to standard error. `logToolCall` writes exactly `tool`, `outcome` (`ok` or a `ToolErrorCode`) and `durationMs`, no arguments and no result. `logFailure` takes a failure kind only. Where a log record would refer to a Customer email address, mask it by the same rule as `maskEmail` in `@bookbone/core` if that function is exported, otherwise do not log addresses at all. Nothing is written to standard output.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.12_
  - [x] 5.3 Write unit tests for Stderr_Email and logging
    - Create `packages/mcp/src/stderr-email.test.ts` and `packages/mcp/src/logging.test.ts`. Assert: writes go to the injected stream and a spy on `process.stdout.write` sees nothing; with no outbox path no file is created, with one the message is appended in order; a forced stream failure and a forced `appendFile` failure each resolve `{ delivered: false }` with a reason that omits the body and do not throw; a log line parses as JSON and has exactly the three documented fields; a log record never contains a generated confirmation code, token, owner key or full email address.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.10, 9.12, 9.13_

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Local runtime and config loading
  - [x] 7.1 Implement the local runtime factory
    - Create `packages/mcp/src/runtime.ts` with `LocalRuntime`, its own `FixedClock` and `SystemClock` (structurally like those of `examples/barbershop/src/clocks.ts`, but owned by this package, with no import of the example) and `createLocalRuntime(options?)`. The fixed instant `2026-12-07T09:00:00.000Z` is hardcoded and not read from any Config_Module. Use `SystemClock` only when `BOOKBONE_DEMO_CLOCK` equals `system`. Read `BOOKBONE_OWNER_API_KEY` once, trim it, and treat an empty result as "no Owner_Key" (`ownerCredential` is `''`). Read `BOOKBONE_MCP_OUTBOX_FILE` and pass it to `StderrEmail`. Build `MemoryStorageAdapter`, `StderrEmail` and the engine through `createEngine` with the same clock.
    - The optional `options` argument lets tests inject a clock, an email adapter, an environment object and a stderr stream, so tests never depend on the real environment or the real time. The defaults match the real runtime.
    - Open no network connection and read no cloud credential. The runtime works with no environment variable set.
    - _Requirements: 1.6, 7.1, 7.2, 9.11, 10.2, 10.6, 10.7, 10.8_
  - [x] 7.2 Implement the config and seed loaders
    - Create `packages/mcp/src/config-loader.ts` with `LoadedConfig`, `loadConfigModule(path)` and `loadSeedModule(path)`. Resolve the path against the current working directory, import it with dynamic `import()` through a `file://` URL, and return a `Result` whose error string names the cause (cannot import, missing `engineConfig`, missing `seedDemo`). Accept `catalogPresentation` when exported. Never import the barbershop files by a static specifier.
    - _Requirements: 1.7, 3.2, 10.3, 10.4_
  - [x] 7.3 Write unit tests for the runtime and loaders
    - Create `packages/mcp/src/runtime.test.ts` and `packages/mcp/src/config-loader.test.ts`. Assert: the runtime uses the fixed instant by default and with any `BOOKBONE_DEMO_CLOCK` other than `system`, and the system clock when it equals `system`; a blank or whitespace-only owner key gives `ownerCredential === ''`; a set key is passed through; the runtime builds with an empty environment; the loaders return an error for a missing file, for a module without `engineConfig` and for a seed module without `seedDemo`, and succeed for a valid fixture module placed under a temporary directory. Use injected environments, not the real `process.env`.
    - _Requirements: 7.1, 7.2, 10.2, 10.3, 10.4, 10.6, 10.7_

- [x] 8. Dispatcher, SDK binding and CLI
  - [x] 8.1 Implement the tool dispatcher
    - Create `packages/mcp/src/tool-dispatch.ts`. For each tool call: run the tool's `validate` first and return `invalidInputError` without calling the engine on failure; never synthesize an `idempotencyKey`; call only the public engine operations (`getAvailability`, `createHold`, `confirmHold`, `bookDirect`, `cancel`, `reschedule`), never the Storage_Port; map the engine `Result` to the tool output or to `mapEngineError`; wrap everything in `try`/`catch` and return `internalError()` for an unexpected exception; log each call with `logToolCall` (tool, outcome, duration).
    - Behavior details: `list_services` builds its result from the `EngineConfig` kept at startup and merges `catalogPresentation` when present; `get_availability` sorts slots by start, applies `limit` (default 50), and returns `total` and `truncated`; a start time without an offset is passed to the engine as a Business_Time_Zone local time and one with an offset as given; `create_booking` and `confirm_booking` and the other Public_Tools send no Owner_Credential; Owner_Tools forward the presented `ownerKey` as the Owner_Credential and never compare it themselves; on `SLOT_UNAVAILABLE` from `create_booking` or `book_as_owner`, look up up to 5 alternatives with `getAvailability` over the requested date plus 6 days (never beyond the engine's 31-day maximum), ordered by distance from the requested start, swallowing any failure of that lookup; no other tool returns alternatives; `confirm_booking` and `confirm_hold_as_owner` return the Management_Token only when the engine returns one, and `managementTokenAlreadyIssued: true` on a replay; no result or error echoes a presented Confirmation_Code, Management_Token or Owner_Key; Public_Tool results never include the Confirmation_Code; a Hold is never reported as a confirmed Booking.
    - _Requirements: 2.3, 2.4, 2.5, 2.8, 2.9, 2.12, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 5.1, 5.3, 5.4, 6.1, 6.2, 6.4, 6.6, 6.8, 6.9, 7.4, 7.5, 7.6, 7.7, 7.10, 7.11, 8.2, 8.7, 8.10, 9.3, 9.8, 9.9, 10.10_
  - [x] 8.2 Implement the SDK binding with owner-key gating
    - Create `packages/mcp/src/mcp-binding.ts`, the only module that imports `@modelcontextprotocol/server`. Export a function that takes the engine, the loaded config, the Owner_Key value and returns a configured `McpServer`. Register each Public_Tool always, and register the four Owner_Tools only when the Owner_Key is non-empty. When it is empty, call `logStartup` with a message that the Owner_Tools are disabled. Wrap each Tool_Registry schema with `fromJsonSchema` immediately before `registerTool`. Return business outcomes as a normal tool result with `isError: true` and `structuredContent` set to the `ToolError`, never as a protocol error, and return successful structured content that conforms to the output schema. Never put the Owner_Key in a description, result or log.
    - Export a separate function that connects the server with `serveStdio` from `@modelcontextprotocol/server/stdio`, so tests can connect the same server to an in-memory transport instead.
    - Confirm the exact SDK signatures against the installed `2.4.0` type declarations before writing code. If `registerTool`, `fromJsonSchema` or `serveStdio` differ from the design, report the difference instead of guessing.
    - _Requirements: 1.4, 2.10, 7.1, 7.2, 7.3, 7.8, 7.9, 7.10, 8.2, 9.1, 10.9_
  - [x] 8.3 Implement the CLI and the executable
    - Create `packages/mcp/src/cli.ts` with an exported `main()` and `packages/mcp/bin/server.ts` that only calls `main()`. `main()` parses `--config <path>` (required) and `--seed <path>` (optional), builds the runtime, loads the config module, calls `engine.loadConfig(engineConfig)`, and on any failure writes the cause to standard error and exits with a non-zero code before registering any tool. When `--seed` is given it loads the seed module and calls `seedDemo(engine, ownerCredential)`, exiting non-zero on error; with no Owner_Key configured it seeds with a random 128-bit credential from `node:crypto` (`randomBytes(16).toString('hex')`) that is never printed and never given to the binding. Then it builds the server and serves it over stdio. A closed stdio connection exits with code 0. Nothing is written to standard output by this code.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 10.9, 9.1_

- [x] 9. Cross-module tests
  - [x] 9.1 Create the shared test helpers
    - Create `packages/mcp/test/helpers.ts` with a function that builds the in-process pair: a fresh runtime from `createLocalRuntime` options (fresh `MemoryStorageAdapter`, a test-owned `FixedClock`, a `StderrEmail` writing to an in-memory `Writable` so the test can read the Confirmation_Code), the server from `mcp-binding.ts`, and a `@modelcontextprotocol/client` `Client` connected over the SDK's `InMemoryTransport` pair. Add helpers to extract the confirmation code from the captured email, call a tool and parse its structured content, and the real `examples/barbershop` `engineConfig` and `seedDemo` loaded through `config-loader.ts` by file path.
    - Create `packages/mcp/test/arbitraries/index.ts` with the shared fast-check generators for this package (idempotency keys, customer data, owner key correct or wrong, and the tagged union of tool calls for Property 1).
    - Do not edit any file under `examples/barbershop`.
    - _Requirements: 11.1, 11.2, 1.7_
  - [x] 9.2 Write the in-process journey test
    - Create `packages/mcp/test/in-process-journey.test.ts`: `list_services`, `get_availability`, `create_booking`, read the Confirmation_Code from the captured email, `confirm_booking`, `reschedule_booking`, `cancel_booking`, then a new `get_availability` showing the freed slot. Also assert that no Public_Tool result contains the Confirmation_Code or the Owner_Key, that the Management_Token appears only in the confirming result, that a repeat of `confirm_booking` with the same key returns `managementTokenAlreadyIssued: true` without a token, that a wrong code returns `UNAUTHORIZED` with a `nextStep`, and that the `create_booking` result has a `nextStep`, status `held` and the Business_Time_Zone.
    - _Requirements: 3.1, 3.3, 3.4, 4.1, 4.2, 4.3, 5.1, 5.3, 5.4, 5.5, 6.1, 6.4, 6.6, 6.9, 11.2, 11.3, 11.4_
  - [x] 9.3 Write the concurrency test
    - Create `packages/mcp/test/concurrency.test.ts`: two `create_booking` calls for the same slot started with `Promise.all` and different idempotency keys produce exactly one `held` result and one `SLOT_UNAVAILABLE` Tool_Error with `alternatives` of at most 5 slots.
    - _Requirements: 4.5, 11.5_
  - [x] 9.4 Write the idempotency test
    - Create `packages/mcp/test/idempotency.test.ts`: repeating `create_booking` with the same key and payload returns the same result and creates exactly one Hold (confirm by the slot staying single-booked); the same key with a different payload returns `IDEMPOTENCY_KEY_CONFLICT`; a mutating call with no `idempotencyKey` returns `INVALID_INPUT` and the server does not generate one.
    - _Requirements: 2.6, 2.8, 2.9, 2.12, 11.6_
  - [x] 9.5 Write the hold expiry test
    - Create `packages/mcp/test/hold-expiry.test.ts`: advance the test `FixedClock` past `holdDurationMinutes`, assert `confirm_booking` on that Hold returns `HOLD_EXPIRED` with the specific `nextStep`, the slot is offered again by `get_availability`, and a later `create_booking` for the same slot succeeds.
    - _Requirements: 4.6, 5.7, 11.7_
  - [x] 9.6 Write the DST error test
    - Create `packages/mcp/test/dst.test.ts`. Use a test-owned fixture config module in `Europe/Madrid` with working hours wide enough to cover the local night of the clock changes, and a test-owned fixed clock set before the chosen dates so lead time does not interfere. Pick the 2027 clock-change dates (spring forward `2027-03-28`, fall back `2027-10-31`) and verify them with the Temporal polyfill in the test, not by assumption. Assert a fall-back-overlap start returns `LOCAL_TIME_AMBIGUOUS` with two offsets in `details`, a spring-forward-gap start returns `LOCAL_TIME_NONEXISTENT`, repeating the ambiguous call with an explicit offset succeeds or returns a non-DST error, and `create_booking` never picks an offset on its own. Generate no dependency on the machine time zone.
    - _Requirements: 8.4, 8.5, 8.10, 11.8_
  - [x] 9.7 Write the owner tools test
    - Create `packages/mcp/test/owner-tools.test.ts`: with no Owner_Key configured, `listTools` contains no Owner_Tool and every Public_Tool still works; with a key configured, a wrong `ownerKey` returns `UNAUTHORIZED` and reveals no identifier status, and the right key books directly with `book_as_owner` (status `confirmed`, Management_Token in that response only); `confirm_hold_as_owner` confirms a hold; `cancel_as_owner` and `reschedule_as_owner` succeed; `book_as_owner` on a taken slot returns `SLOT_UNAVAILABLE` with alternatives; the Owner_Key never appears in any result, description or captured log line.
    - _Requirements: 7.1, 7.2, 7.4, 7.5, 7.6, 7.7, 7.8, 7.10, 7.11, 11.9_
  - [x] 9.8 Write property test for secret leakage
    - **Property 1: No secret appears in any serialized tool output except the single issuing response**
    - Create `packages/mcp/test/secret-leakage.property.test.ts`. Generate a sequence of tool calls (`create_booking`, `confirm_booking`, `cancel_booking`, `reschedule_booking`, `book_as_owner`) with generated idempotency keys and a correct or wrong Owner_Key, replay it against a fresh in-process pair per run, and serialize every result. Assert the Owner_Key appears in no result, and that each Confirmation_Code and each Management_Token appears at most once and only in its designated issuing response (the Confirmation_Code in none, since it only reaches the email). Keep the per-run setup cheap enough for `numRuns: 100` or more, and use a seeded runner so a failure reproduces.
    - **Validates: Requirements 4.3, 5.3, 5.4, 6.9, 7.6, 7.10, 9.8, 9.9, 9.10**
  - [x] 9.9 Write the child-process stdio smoke test
    - Create `packages/mcp/test/stdio-smoke.test.ts`: spawn `tsx packages/mcp/bin/server.ts --config examples/barbershop/src/bookbone.config.ts --seed examples/barbershop/src/seed.ts` with `node:child_process` `spawn` and an explicit minimal environment, send `initialize` and `tools/list` JSON-RPC messages on stdin, and assert every line on stdout parses as a JSON-RPC message and the list holds the public tools and no Owner_Tool. Run a scripted `create_booking` and assert the captured email appears on stderr and not on stdout. Also spawn it with a missing `--config` path and assert a non-zero exit code with a message on stderr, and end the stdin of the first process and assert exit code 0. Always kill the child in `afterEach`, and set a generous timeout.
    - _Requirements: 9.1, 9.6, 10.1, 10.3, 10.9, 11.11_

- [x] 10. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Architecture and policy checks
  - [x] 11.1 Write the architecture and policy test
    - Create `packages/mcp/src/architecture.test.ts`, following `packages/core/src/architecture.test.ts`. Read `packages/mcp/src/**/*.ts` and `packages/mcp/bin/**/*.ts` as text and assert: `@modelcontextprotocol/server` is imported only by `mcp-binding.ts` (and `@modelcontextprotocol/client` only by files under `test/`); `tool-registry.ts` and `validation.ts` import no MCP SDK, no `zod`, no `ajv` and no `@bookbone/core` runtime code; no file imports an adapter package, the AWS SDK, Stripe, a network module (`node:http`, `node:https`, `node:http2`, `node:net`, `node:tls`, `node:dgram`, `node:dns`), a `packages/core` path or an `examples/` path; every `@bookbone/core` import goes through the package entry point; no source file writes to `process.stdout` or calls `console.log`; no source file reads the system clock outside `runtime.ts` (`Date.now`, `new Date()`); `packages/mcp/package.json` is private, has every dependency version exact with no `^` or `~`, lists no `zod` or `ajv`, and depends on `@bookbone/core`; `docs/adr/README.md` lists ADR 0013 and the ADR file exists; `docs/adr/0006-idempotency-keys.md` contains the clarification heading; the root `package.json` has the `mcp:barbershop` script; the git diff of `packages/core` and `examples/barbershop` is not inspected here, so assert instead that no file of this package under `src` or `test` writes into those folders.
    - _Requirements: 1.2, 1.4, 1.5, 1.6, 1.7, 1.9, 2.13, 9.1, 10.1, 11.13_

- [x] 12. README
  - [x] 12.1 Write the package README
    - Create `packages/mcp/README.md` in English: what the MCP_Server is, how to start it with `npm run mcp:barbershop`, and the tools split into Public_Tools and Owner_Tools with one line each. Include the Kiro `.kiro/settings/mcp.json` example from the design (`npx tsx packages/mcp/bin/server.ts --config ... --seed ...`) with only a placeholder for `BOOKBONE_OWNER_API_KEY`.
    - Explain that the Confirmation_Code appears on the server's standard error (and in the optional outbox file), where an MCP client shows that stream, and that the Agent never sees the code and must ask the Customer for it. List `BOOKBONE_OWNER_API_KEY`, `BOOKBONE_DEMO_CLOCK` and `BOOKBONE_MCP_OUTBOX_FILE`, say none is required, say the outbox file also stores each demo email including the code, and warn that the fixed clock date is 2026-12-07 and the seed uses December 2026. Document that an `ownerKey` passed as a tool argument passes through the Agent context, so the model provider and the client logs can see it, and advise using the Owner_Tools only with a trusted Agent and client. Add one example conversation of an Agent booking a haircut with `create_booking` and `confirm_booking`, with the tool names and the `nextStep` guidance, using output copied from a real run. Note that there is no booking status tool in v1. Link ADRs 0004, 0006, 0008 and 0013, and the booking invariants file (check the path before linking).
    - _Requirements: 7.12, 12.1, 12.2, 12.3, 12.4, 12.5_

- [x] 13. Changelog and root README
  - [x] 13.1 Update the CHANGELOG and the root README
    - Add an entry under `[Unreleased]` in `CHANGELOG.md` for the `packages/mcp` stdio MCP server, the ten tools, the `mcp:barbershop` script, the two new pinned dependencies (ADR 0013) and the ADR 0006 clarification.
    - Add a link to `packages/mcp/README.md` in the root `README.md`.
    - _Requirements: 12.6, 12.7_

- [-] 14. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.
  - Run `npm test`, `npm run lint`, `npm run typecheck` and `npm run format:check` from the root, confirm `npm ci` resolves from the lockfile, and confirm `git status` shows no change under `packages/core` or `examples/barbershop`.
  - _Requirements: 1.7, 11.1, 11.13_

## Notes

- The test sub-tasks are required, not optional, because Requirement 11 makes the automated tests part of the deliverable. The three property tests (3.4, 4.3 and 9.8) are the only property-based tests, as the design states. The engine's own invariants are proven in `booking-engine-core` and are not re-proven here.
- Each task references specific requirements for traceability.
- Checkpoints ensure incremental validation.
- `packages/core` and `examples/barbershop` must stay unchanged. A missing export is reported, not worked around (Requirement 1.8).
- Implementation language is TypeScript, as used in the design.
- SDK versions are pinned to `2.4.0` per the design. Task 1.1 re-checks them against the registry before any dependency is installed.
- The DST test uses a test-owned fixture and clock because the fixed demo clock (2026-12-07) is after the 2026 clock changes and the barbershop shop hours do not cover the local night.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "2.3"] },
    { "id": 3, "tasks": ["3.1", "5.1", "5.2"] },
    { "id": 4, "tasks": ["3.2", "5.3", "7.1", "7.2"] },
    { "id": 5, "tasks": ["3.3", "3.4", "4.1", "7.3"] },
    { "id": 6, "tasks": ["4.2", "4.3"] },
    { "id": 7, "tasks": ["6"] },
    { "id": 8, "tasks": ["8.1"] },
    { "id": 9, "tasks": ["8.2"] },
    { "id": 10, "tasks": ["8.3"] },
    { "id": 11, "tasks": ["9.1"] },
    { "id": 12, "tasks": ["9.2", "9.3", "9.4", "9.5", "9.6", "9.7", "9.8", "9.9"] },
    { "id": 13, "tasks": ["10"] },
    { "id": 14, "tasks": ["11.1", "12.1"] },
    { "id": 15, "tasks": ["13.1"] },
    { "id": 16, "tasks": ["14"] }
  ]
}
```
