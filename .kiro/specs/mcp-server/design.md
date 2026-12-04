# Design Document

## Overview

`packages/mcp` exposes the services-model Booking_Engine of `packages/core` to AI agents over the Model Context Protocol, using stdio as its only transport. It has no booking logic of its own: every rule (overlap, lead time, hold expiry, idempotency, DST, authorization) comes from `@bookbone/core`'s `BookingEngine`, created once at startup and called through its public facade (`loadConfig`, `getAvailability`, `createHold`, `confirmHold`, `bookDirect`, `cancel`, `reschedule`). This package's own code is limited to: a Tool_Registry of SDK-independent tool definitions (name, description, JSON Schema, Strict_Validation), a thin MCP SDK binding that registers those tools and dispatches calls to the engine, an error mapper from `BookingErrorCode` to `Tool_Error`, a `Stderr_Email` adapter, startup wiring that loads `examples/barbershop`'s `EngineConfig` and seed by file path, and tests that drive the tools the way an agent does.

Two fields of the existing `@bookbone/core` public API drive the design directly:

- `BookingEngine`'s seven methods all take `input: unknown`, so the MCP SDK's own argument validation and this package's Strict_Validation are a second, independent layer in front of the engine's own `domain/validation.ts` — the MCP layer must reject malformed input itself (Requirement 2) because the Agent-facing error needs a `nextStep`, which the engine's `BookingError` does not carry.
- `ConsoleEmailAdapter` (`packages/core/src/adapters/console-email.ts`) writes to `process.stdout`; on a stdio MCP server that stream carries JSON-RPC, so this package needs its own `EmailPort` implementation, not the core one.

## Research: choosing the MCP SDK

### Candidates and the facts that decide between them

Two npm scopes currently answer to "the official TypeScript MCP SDK":

| Package                                                                   | Latest                          | Shape                                                                         | Node   | Zod                                                                |
| ------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------ |
| `@modelcontextprotocol/sdk` (v1 line)                                     | `1.32.2` (published 2026-10-23) | single package, deep import paths (`@modelcontextprotocol/sdk/server/mcp.js`) | `>=18` | peer `^3.25 \|\| ^4.0`, plus a dependency on `ajv` for JSON Schema |
| `@modelcontextprotocol/server` + `@modelcontextprotocol/client` (v2 line) | `2.4.0` (published 2026-10-23)  | split packages, `exports` map with Node-only code behind `./stdio`            | `>=20` | dependency `^4.2.0` (bundled transitively, not a peer)             |

The v2 line is the current stable release, implementing the 2026-07-28 MCP spec; the project's own docs describe v2 as "the stable release line... It replaces the single `@modelcontextprotocol/sdk` package from v1" ([ts.sdk.modelcontextprotocol.io/v2/api/@modelcontextprotocol/server](https://ts.sdk.modelcontextprotocol.io/v2/api/@modelcontextprotocol/server/)). The split exists because a server and a client have disjoint dependency trees (Express/Hono/Fastify adapters only matter to a server; OAuth/PKCE helpers only matter to a client); `packages/mcp` is a server only, so it needs `@modelcontextprotocol/server`, not `@modelcontextprotocol/client` ([ts.sdk.modelcontextprotocol.io/v2/get-started/packages](https://ts.sdk.modelcontextprotocol.io/v2/get-started/packages)).

Verified directly from the published package (`npm view`, `npm pack` and inspection of the shipped `.d.mts` files for `@modelcontextprotocol/server@2.4.0`):

- `engines.node: ">=20"` — compatible with this repository's pinned Node 22.
- `"type": "module"`, `exports` map with `import`/`require` conditions and a dedicated `./stdio` subpath (`import { serveStdio } from '@modelcontextprotocol/server/stdio'`) that is the only place `node:child_process`-adjacent, Node-only code lives; the package root is runtime-neutral.
- Tool schemas are **not** zod-specific: `registerTool`'s `inputSchema`/`outputSchema` accept any [Standard Schema](https://standardschema.dev) that can emit JSON Schema (Zod v4, ArkType, Valibot via a wrapper), confirmed by the SDK's own docs page on schema libraries ([ts.sdk.modelcontextprotocol.io/v2/advanced/schema-libraries](https://ts.sdk.modelcontextprotocol.io/v2/advanced/schema-libraries)) and by the merged PR that made this library-agnostic ([typescript-sdk#1689](https://github.com/modelcontextprotocol/typescript-sdk/pull/1689)). The package also exports `fromJsonSchema<T>(schema, validator?)`, which wraps a **plain JSON Schema document** — no schema library at all — into the Standard Schema shape `registerTool` expects, verified in the shipped `dist/index.d.mts` (`declare function fromJsonSchema<T = unknown>(schema: JsonSchemaType, validator?: jsonSchemaValidator): StandardSchemaWithJSON<T, T>`).
- `zod` (`^4.2.0`) is a **regular dependency** of `@modelcontextprotocol/server`, not a peer dependency — the SDK uses it internally for its own protocol/wire schemas, but a consumer that only calls `fromJsonSchema` never has to add Zod to its own `package.json` or write a single Zod schema.
- The default JSON Schema validator for `fromJsonSchema` and for elicitation responses is runtime-selected: AJV (bundled, `ajv@^8.17.1` + `ajv-formats`) on Node, `@cfworker/json-schema` on Workers/browsers. Both are reachable through dedicated subpaths (`@modelcontextprotocol/server/validators/ajv`, `.../validators/cf-worker`) if an explicit choice is ever needed; this design does not need one, since the Node default (AJV) is exactly right for a stdio server that only ever runs under Node.
- `serveStdio(factory, options?)` (from `@modelcontextprotocol/server/stdio`) is the documented one-call way to run a server over stdio: it owns the protocol-era negotiation and pins one `McpServer` instance (built by `factory`) for the connection's lifetime.

### Decision

Use **`@modelcontextprotocol/server@2.4.0`** (pinned exact) as the only MCP SDK dependency of `packages/mcp`. Do not add `@modelcontextprotocol/sdk` (the v1 line — superseded) and do not add `@modelcontextprotocol/client` (this package is a server only; the in-process test described under Testing Strategy uses the SDK's own `InMemoryTransport`, which both the server and client packages export, paired with a minimal client built from `@modelcontextprotocol/client` as a **devDependency** only, never shipped).

Crucially for Requirement 1.2–1.4 (Tool_Registry imports no MCP SDK): the Tool_Registry expresses every input/output schema as a **plain JSON Schema document** (`JsonSchemaType`-shaped plain objects — no Zod, no `fromJsonSchema` call) plus its own hand-written Strict_Validation function per schema (Requirement 2, Components section below). The MCP binding module is the only place that imports `@modelcontextprotocol/server`, and the only place it touches the Tool_Registry's schemas is wrapping each one with `fromJsonSchema<T>(schema)` immediately before calling `registerTool`. This keeps the registry importable by a future WebMCP adapter (ADR 0008) with zero MCP SDK or Zod dependency, while still letting the MCP binding reuse the SDK's bundled AJV validator through `fromJsonSchema` instead of writing a second JSON Schema validator.

### ADR 0013 (new)

Per `tech.md`'s "no new dependency without a short ADR" rule, this spec adds `docs/adr/0013-mcp-typescript-sdk-v2.md` (numbering continues from ADR 0012) and a new row in `docs/adr/README.md`'s index. Full text:

```markdown
# 0013: MCP TypeScript SDK v2 (@modelcontextprotocol/server)

Status: Accepted

## Context

`packages/mcp` needs to speak the Model Context Protocol over stdio (ADR 0008: MCP is primary).
Two npm scopes currently claim the "official TypeScript MCP SDK" name: the v1 line
(`@modelcontextprotocol/sdk`, latest `1.32.2`) and the v2 line, split into
`@modelcontextprotocol/server` and `@modelcontextprotocol/client` (latest `2.4.0` each, published
2026-10-23). v2 implements the current (2026-07-28) MCP spec and is the project's documented stable
release line; v1 is the superseded, single-package shape with deep import paths.

`packages/mcp` is a server only — it never acts as an MCP client — so it needs exactly one of the
two v2 packages, not the single all-in-one v1 package.

tech.md requires strict TypeScript and pinned exact versions; structure.md requires the Tool_Registry
of `packages/mcp` to import no MCP SDK, so the SDK choice must not leak into the shared schema module
that a future WebMCP adapter will also use.

## Decision

- Depend on `@modelcontextprotocol/server` pinned to `2.4.0` (exact) as the sole MCP SDK dependency
  of `packages/mcp`. Do not depend on `@modelcontextprotocol/sdk` (v1, superseded) or on
  `@modelcontextprotocol/client` (this package never acts as a client in production; an in-process
  test pairs it with the client package as a devDependency only).
- `@modelcontextprotocol/server`'s `engines.node` is `>=20`, compatible with this repository's pinned
  Node 22 (`.nvmrc` = `22`).
- Use the server's `fromJsonSchema<T>(schema)` helper to register tools from the plain JSON Schema
  documents the Tool_Registry already defines, rather than writing tool schemas in Zod. This avoids
  adding Zod (a regular, not peer, dependency of `@modelcontextprotocol/server`) to `packages/mcp`'s
  own `package.json`, and keeps the Tool_Registry importable with no MCP SDK and no schema library
  on its own import graph.
- Use `serveStdio` from the `@modelcontextprotocol/server/stdio` subpath to run the server; this is
  the SDK's documented one-call stdio entry point and keeps Node-only code (the subpath) out of the
  package's root entry point.
- Rely on the SDK's bundled AJV validator (the Node default for `fromJsonSchema`) rather than adding
  a second JSON Schema validator dependency.

## Consequences

- Two new pinned dependencies recorded in `packages/mcp/package.json` and `package-lock.json`:
  `@modelcontextprotocol/server@2.4.0` (dependency) and `@modelcontextprotocol/client@2.4.0`
  (devDependency, for the in-process test transport only).
- `zod@^4.2.0` and `ajv@^8.17.1` arrive transitively through `@modelcontextprotocol/server` but are
  never imported directly by any module in `packages/mcp`.
- If the project later needs a WebMCP adapter (ADR 0008) or an HTTP transport, it reuses the same
  Tool_Registry; only a new thin binding module needs a new SDK-specific dependency, following this
  same pattern.
- Revisit if `@modelcontextprotocol/server` ships a 3.x line with a breaking change to
  `registerTool`, `fromJsonSchema`, or `serveStdio`.
```

### ADR 0006 clarification (new)

Requirement 2.13 asks for a short clarification of ADR 0006 ("Mutations are idempotent through keys"). ADR 0006's existing "Consequences" section says: _"If an agent sends no key, the server derives one only where that is safe. Otherwise it generates one and returns it."_ That escape hatch does not apply to the MCP tools: every mutating tool requires `idempotencyKey` from the Agent and the MCP_Server never derives or generates one on the Agent's behalf (Requirement 2.6, 2.12). This design specifies the clarification's content; `tasks.md` appends it to `docs/adr/0006-idempotency-keys.md` (not a new ADR number — a clarifying addition to the existing accepted decision) as part of implementation:

```markdown
## Clarification (packages/mcp)

The MCP tools (`packages/mcp`) always require `idempotencyKey` as an explicit argument on every
mutating tool and never take the "generates one and returns it" branch described above: an Agent
that forgets the key gets `INVALID_INPUT`, not a server-generated key. The reason is that an MCP
tool call is a single round trip with no session the server can tie a generated key to across a
retry; only the Agent knows when it is retrying the same intended action, so only the Agent can
supply a stable key across that retry.
```

## Architecture

```mermaid
flowchart TB
    subgraph client["MCP_Client (Kiro, etc.)"]
        AGENT["Agent"]
    end

    subgraph mcp["packages/mcp"]
        BIN["bin/server.ts\n(CLI entry: --config, --seed)"]
        RUNTIME["runtime.ts\n(Local_Runtime factory:\nFixedClock/SystemClock,\nMemoryStorageAdapter,\nStderr_Email)"]
        STDERR_EMAIL["stderr-email.ts\n(Stderr_Email: EmailPort)"]
        BINDING["mcp-binding.ts\n(registers tools on McpServer,\nthe only module importing\n@modelcontextprotocol/server)"]
        REGISTRY["tool-registry.ts\n(Tool_Definition[],\nJSON Schema + Strict_Validation,\nSDK-independent)"]
        DISPATCH["tool-dispatch.ts\n(maps Tool_Definition call\n-> BookingEngine call\n-> Tool_Error | success)"]
        ERRORS["error-mapping.ts\n(BookingErrorCode -> Tool_Error,\nnextStep text, alternative slots)"]
        LOG["logging.ts\n(stderr JSON lines, redaction)"]
        BIN --> RUNTIME
        BIN --> BINDING
        RUNTIME --> STDERR_EMAIL
        BINDING --> REGISTRY
        BINDING --> DISPATCH
        DISPATCH --> ERRORS
        DISPATCH --> LOG
        DISPATCH -->|"calls public methods only"| ENGINE
    end

    subgraph core["@bookbone/core (unchanged)"]
        ENGINE["BookingEngine\n(createEngine)"]
        STORAGE["MemoryStorageAdapter"]
        ENGINE --> STORAGE
    end

    subgraph example["examples/barbershop (unchanged)"]
        CONFIGMOD["bookbone.config.ts\n(engineConfig, catalogPresentation)"]
        SEEDMOD["seed.ts\n(seedDemo)"]
    end

    AGENT -->|"stdio / JSON-RPC"| BIN
    BIN -.->|"import by file path\n(engineConfig, catalogPresentation)"| CONFIGMOD
    BIN -.->|"import by file path\n(seedDemo)"| SEEDMOD
    RUNTIME --> ENGINE
```

### File layout under `packages/mcp`

```
packages/mcp/
  package.json              # @bookbone/mcp, private, deps: @bookbone/core, @modelcontextprotocol/server
  tsconfig.json
  README.md
  src/
    tool-registry.ts         # Requirement 1.2, 1.3, 2.1, 2.2, 2.6, 2.10, 2.11
    tool-registry.test.ts
    validation.ts            # Strict_Validation helpers shared by every schema (Requirement 2.3-2.5)
    validation.test.ts
    error-mapping.ts         # Requirement 8 (Tool_Error, nextStep, alternative slots)
    error-mapping.test.ts
    error-mapping.property.test.ts
    stderr-email.ts          # Requirement 9.6, 9.7, 9.10-9.13 (Stderr_Email)
    stderr-email.test.ts
    logging.ts                # Requirement 9.1-9.5 (redacted JSON-line logger)
    logging.test.ts
    runtime.ts                # Requirement 10.2, 10.6 (Local_Runtime factory)
    tool-dispatch.ts          # Requirement 3-7 (Tool_Definition call -> engine call)
    mcp-binding.ts             # the only module importing @modelcontextprotocol/server
    config-loader.ts          # Requirement 10.3, 10.4 (import Config_Module/Seed_Module by path)
    config-loader.test.ts
    cli.ts                    # Requirement 10.1 (parses --config/--seed, calls runtime + binding)
  bin/
    server.ts                 # thin executable: `tsx packages/mcp/bin/server.ts`
  test/
    in-process-journey.test.ts   # Requirement 11.2, 11.3, 11.4
    concurrency.test.ts          # Requirement 11.5
    idempotency.test.ts          # Requirement 11.6
    hold-expiry.test.ts          # Requirement 11.7
    dst.test.ts                  # Requirement 11.8
    owner-tools.test.ts          # Requirement 11.9
    stdio-smoke.test.ts          # Requirement 11.11 (child-process)
    arbitraries/
      index.ts                   # shared fast-check generators for this package
```

No empty placeholder directories are created; every file listed above is created with real content by a `tasks.md` task.

### Why startup loads the example by file path

`examples/barbershop/test/architecture.test.ts` allow-lists only `@bookbone/core`, a relative import inside the example, and a small set of non-network `node:` built-ins as import specifiers inside `examples/barbershop/src/**/*.ts`. Adding `import '@bookbone/mcp'` to any file under that `src` tree would fail that test and would also point the dependency arrow the wrong way (the example should not depend on the server that demonstrates it). `cli.ts` therefore takes `--config <path>` and `--seed <path>` as **file paths** resolved relative to the current working directory, and uses a dynamic `import()` (via `config-loader.ts`) to load whatever module lives there — for the barbershop demo, that path happens to be `examples/barbershop/src/bookbone.config.ts` and `examples/barbershop/src/seed.ts`, but `packages/mcp` never names those files statically, so the import boundary is never crossed in either direction. The same mechanism works unmodified for `examples/pole-studio` or `examples/restaurant` once those exist.

## Components and Interfaces

### Tool_Registry (`tool-registry.ts`)

```ts
export type ToolErrorCode =
  | 'SLOT_UNAVAILABLE'
  | 'HOLD_EXPIRED'
  | 'INSUFFICIENT_LEAD_TIME'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'ATTEMPT_LIMIT_REACHED'
  | 'DEADLINE_PASSED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR'
  | 'LOCAL_TIME_NONEXISTENT'
  | 'LOCAL_TIME_AMBIGUOUS'
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR';

/** Plain JSON Schema document (Draft 2020-12 object form), no SDK, no schema library. */
export type JsonSchemaDoc = Readonly<Record<string, unknown>>;

export interface StrictValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  /** Present when ok is false: up to 50 field names, each with a reason. */
  readonly invalidFields?: ReadonlyArray<{ readonly field: string; readonly reason: string }>;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  readonly name: string; // snake_case, verb-first
  readonly description: string; // what it does, what it returns, what to tell the Customer next
  readonly inputSchema: JsonSchemaDoc;
  readonly outputSchema: JsonSchemaDoc;
  readonly kind: 'public' | 'owner';
  readonly mutates: boolean; // true => inputSchema must require idempotencyKey
  readonly includesAlternativeSlots: boolean; // true only for create_booking, book_as_owner
  validate(input: unknown): StrictValidationResult<TInput>;
}

export const TOOL_REGISTRY: readonly ToolDefinition[]; // the 10 tools of Requirement 2.1
export const TOOL_ERROR_CODES: readonly ToolErrorCode[]; // the stable, testable set (Requirement 8.8)
```

`validate` is hand-written per tool (not generated from `inputSchema` at runtime) so that `tool-registry.test.ts` can assert, for every entry, that `validate` rejects exactly the unknown-field and type/range cases `inputSchema` declares — this is what keeps the JSON Schema document and the validator from drifting apart without needing a schema-compiling library inside the registry itself. `validation.ts` provides the shared primitives (`requireString`, `requireIdempotencyKey`, `rejectUnknownFields`, `collect`), mirroring the shape of `packages/core/src/domain/validation.ts`'s `Collector` so the two validators read the same way, without importing from `@bookbone/core`'s internal path (Requirement 1.6).

Each `outputSchema` declares a time field as `{ "type": "string", "format": "date-time" }` for the UTC instant and a sibling `"businessTimeZone": { "type": "string" }`, per Requirement 2.11. Each mutating tool's `inputSchema` declares `idempotencyKey: { "type": "string", "minLength": 1, "maxLength": 128 }` as required, and declares `"additionalProperties": false` so `fromJsonSchema`'s AJV-backed validation (defense in depth behind Strict_Validation) also rejects unknown fields.

### Error mapping (`error-mapping.ts`)

```ts
export interface ToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly nextStep: string;
  /** Only on SLOT_UNAVAILABLE from create_booking / book_as_owner. */
  readonly alternatives?: readonly AlternativeSlot[];
}

export interface AlternativeSlot {
  readonly start: string; // UTC instant
  readonly end: string;
  readonly staffMemberId: string;
  readonly businessTimeZone: string;
}

/** Total over BookingErrorCode (Requirement 8.8, 8.9) plus INVALID_INPUT and INTERNAL_ERROR. */
export function mapEngineError(error: BookingError): ToolError;
export function invalidInputError(
  invalidFields: ReadonlyArray<{ field: string; reason: string }>,
): ToolError;
export function internalError(): ToolError; // fixed message, no stack trace, no exception message
```

`mapEngineError` is a pure function with one `switch` arm per `BookingErrorCode` (the ten codes exported by `@bookbone/core`'s `types.ts`); a `default` arm is unreachable by TypeScript's exhaustiveness check on the union, which is how Requirement 8.8's "total over the engine's error codes" is enforced at compile time, not just at test time. The arm for `LOCAL_TIME_AMBIGUOUS` copies `error.details.offsets` verbatim (the engine already returns both offsets, per `time/index.ts`); the arm for `INSUFFICIENT_LEAD_TIME` copies `error.details.earliestStart` (already present per `holds.ts`'s `earliestStart: formatIso(earliest)`); the arm for `DEADLINE_PASSED` copies `error.details.limit` (`bookings.ts`'s `limit: formatIso(limit)`). None of these require a change to `packages/core`.

Alternative slots (Requirement 4.5, 7.11) are computed by `tool-dispatch.ts`, not `error-mapping.ts`: on a `SLOT_UNAVAILABLE` result from `createHold` or `bookDirect`, the dispatcher calls `engine.getAvailability` for the same `serviceSequence` over a bounded window (the requested date plus the following 6 days, capped at the engine's 31-day `MAX_INTERVAL_DAYS`), sorts by absolute distance from the requested start, and passes up to 5 to `mapEngineError`'s `alternatives` field. A `getAvailability` failure during this best-effort lookup is swallowed (the `Tool_Error` still carries `SLOT_UNAVAILABLE` with no `alternatives` field) so a secondary failure never masks the primary one.

### Owner-key handling

`runtime.ts` reads `BOOKBONE_OWNER_API_KEY` once at startup and trims it; an empty result after trimming means "no Owner_Key configured" (Requirement 7.1). `mcp-binding.ts` registers the four Owner_Tools only when that value is non-empty, and passes the same string to `createEngine({ ownerCredential })`, which is the Owner_Credential the engine itself already compares in constant time (`domain/secrets.ts`'s `verifyOwnerCredential` → `constantTimeEquals`) before any effect — `packages/mcp` does not re-implement that comparison. Every Owner_Tool's `inputSchema` requires `ownerKey: { type: 'string', minLength: 1 }`; `tool-dispatch.ts` forwards the presented value as `ownerCredential` on the underlying engine call and never compares it itself, so a wrong key surfaces as the engine's own `UNAUTHORIZED` (Requirement 7.4, 7.5), mapped like any other engine error.

### Idempotency keys (ADR 0006 clarification)

Every mutating `ToolDefinition.validate` rejects a missing `idempotencyKey` as `INVALID_INPUT` before any engine call (Requirement 2.4, 2.12); `tool-dispatch.ts` never synthesizes one. Repeats and conflicts are handled entirely by the engine's own idempotency record (`domain/idempotency.ts`, keyed in `StoragePort`) — `packages/mcp` forwards `idempotencyKey` unchanged and returns whatever `Result` the engine produces, including `IDEMPOTENCY_KEY_CONFLICT` on a payload mismatch (Requirement 2.9) and the stored first result on an exact repeat (Requirement 2.8).

### Stderr_Email (`stderr-email.ts`)

```ts
export interface StderrEmailOptions {
  readonly outboxFilePath?: string; // from BOOKBONE_MCP_OUTBOX_FILE only
  readonly stderrStream?: NodeJS.WritableStream; // injected for tests; defaults to process.stderr
}

export class StderrEmail implements EmailPort {
  constructor(options?: StderrEmailOptions);
  send(message: EmailMessage): Promise<EmailResult>;
}
```

`send` formats one line (`[bookbone-demo-email] to=<address> subject=<subject>\n<body>\n`) and writes it to the injected stderr stream — never `process.stdout` (Requirement 9.1, 9.7). When `outboxFilePath` is set, it also appends the same formatted message to that file with `node:fs`'s `appendFile` (creating the file on first write, never on an unset path — Requirement 9.13). A stream write failure or an `appendFile` rejection is caught inside `send`: the method resolves `{ delivered: false, reason: <failure kind only> }` and never throws, so a demo-email failure cannot crash the server (Requirement 9.7, 9.12); the failure is also reported through `logging.ts` naming only the failure kind (`'stderr_write_failed'` or `'outbox_write_failed'`), never the message body.

### Logging (`logging.ts`)

```ts
export interface ToolCallLogEntry {
  readonly tool: string;
  readonly outcome: 'ok' | ToolErrorCode;
  readonly durationMs: number;
}

export function logToolCall(entry: ToolCallLogEntry): void; // one JSON line to stderr
export function logStartup(message: string): void;
export function logFailure(kind: string): void; // email delivery failures only, no body/address
```

`logToolCall` writes exactly the three fields of Requirement 9.3 — no arguments, no result payload — so a Tool_Error's `details` (which may legitimately echo back a `holdId` or a staff identifier, never a secret) never reaches the log by accident. This is a narrower surface than `@bookbone/core`'s own `createLogger`/`FORBIDDEN_FIELDS` masking (which logs structured domain events); `packages/mcp` does not reuse that logger because its event shape (`HoldLogEntry | BookingLogEntry`) is for the engine's own notice-delivery failures, not tool-call outcomes — both loggers independently satisfy the "no secret, no full email" rule (Requirement 9.4, 9.5) for their own event kind.

### Local Runtime and startup (`runtime.ts`, `config-loader.ts`, `cli.ts`, `bin/server.ts`)

```ts
export interface LocalRuntime {
  readonly engine: BookingEngine;
  readonly clock: ClockPort;
  readonly ownerCredential: string; // '' means "no Owner_Key configured"
}

export function createLocalRuntime(): LocalRuntime; // Requirement 10.6: fixed clock unless BOOKBONE_DEMO_CLOCK=system

export interface LoadedConfig {
  readonly engineConfig: EngineConfig;
  readonly catalogPresentation?: CatalogPresentation; // ServicePresentation/StaffPresentation shape from Requirement 3.2
}

export async function loadConfigModule(path: string): Promise<Result<LoadedConfig, string>>;
export async function loadSeedModule(
  path: string,
): Promise<
  Result<
    (engine: BookingEngine, ownerCredential: string) => Promise<Result<unknown, BookingError>>,
    string
  >
>;
```

`cli.ts` parses `--config <path>` (required) and `--seed <path>` (optional) from `process.argv`, in that order: build `LocalRuntime` → dynamic-import the config module → `engine.loadConfig(engineConfig)` → if that fails, write the cause to stderr and `process.exit(1)` before registering any tool (Requirement 10.3) → if `--seed` was given, dynamic-import the seed module and call its `seedDemo(engine, ownerCredential)`, exiting non-zero on failure (Requirement 10.4) → if `--seed` was given and no Owner_Key is configured, generate a random 128-bit credential for that run with `node:crypto`'s `randomBytes(16).toString('hex')` (the same pattern `examples/barbershop/src/runtime.ts` already uses) and never print it (Requirement 10.5) → hand the engine to `mcp-binding.ts`, which registers tools (owner tools only if `ownerCredential !== ''`) and calls `serveStdio`. `bin/server.ts` is the one-line executable (`#!/usr/bin/env node` is unnecessary since it is always invoked through `tsx`) that calls `cli.ts`'s exported `main()`.

The fixed clock stays the hardcoded constant from the barbershop example (`2026-12-07T09:00:00.000Z`), not read from the Config_Module, per the user's decision; `runtime.ts` defines its own `FixedClock`/`SystemClock` pair (structurally identical to `examples/barbershop/src/clocks.ts`'s, but owned by `packages/mcp` so the package has no import of the example) selected by `BOOKBONE_DEMO_CLOCK === 'system'`.

The root `package.json` gains one script:

```json
"mcp:barbershop": "tsx packages/mcp/bin/server.ts --config examples/barbershop/src/bookbone.config.ts --seed examples/barbershop/src/seed.ts"
```

### Kiro MCP configuration example (for the README)

```json
{
  "mcpServers": {
    "bookbone-barbershop": {
      "command": "npx",
      "args": [
        "tsx",
        "packages/mcp/bin/server.ts",
        "--config",
        "examples/barbershop/src/bookbone.config.ts",
        "--seed",
        "examples/barbershop/src/seed.ts"
      ],
      "env": {
        "BOOKBONE_OWNER_API_KEY": "replace-with-your-own-owner-key"
      }
    }
  }
}
```

## Data Models

`packages/mcp` defines no new persisted data model; it is a stateless-at-rest translation layer over `@bookbone/core`'s existing types (`EngineConfig`, `Slot`, `CreateHoldResult`, `ConfirmHoldResult`, `BookDirectResult`, `CancelBookingResult`/`CancelHoldResult`, `RescheduleResult`, `BookingError`). The only new shapes are the ones in the Components section above (`ToolDefinition`, `ToolError`, `AlternativeSlot`, `LocalRuntime`, `LoadedConfig`), all in-memory and request-scoped. `CatalogPresentation` is re-exported, not redefined, from the loaded Config_Module.

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees._

Most of this package's acceptance criteria describe wiring, startup sequencing, logging format, and documentation — these are integration and example-based concerns (see the `booking-engine-core` design's own rationale for the same split) and do not range over a meaningful input space. The engine's own invariants (no double booking, idempotency replay, DST handling, authorization, secret non-leakage at the engine boundary) are proven once by `fast-check` property tests in `booking-engine-core` and are inherited here, not re-proven, because `packages/mcp` calls the engine as a black box. Three genuinely universal behaviors remain, specific to this package's own pure logic:

### Property 1: No secret appears in any serialized tool output except the single issuing response

_For any_ sequence of tool calls generated against a model of the public and owner tools (a hold is created, then optionally confirmed, cancelled, or rescheduled, with random Idempotency_Keys, random Customer data, and a random Owner_Key presented correctly or incorrectly), serializing every `ToolResult` the sequence produces to JSON and searching for the Confirmation_Code, the Management_Token, and the configured Owner_Key SHALL find the Owner_Key in no result at all, and SHALL find the Confirmation_Code and the Management_Token in at most the one result that is documented to issue each of them (Requirement 4.3, 5.3, 5.4, 6.9, 7.6, 7.10, 9.8, 9.9).

**Validates: Requirements 4.3, 5.3, 5.4, 6.9, 7.6, 7.10, 9.8, 9.9, 9.10**

- **Test file**: `packages/mcp/test/secret-leakage.property.test.ts`
- **Arbitraries**: `fc.commands`-style model of a sequence of tool calls over an in-process server/engine pair (`fc.array` of a tagged union of `create_booking | confirm_booking | cancel_booking | reschedule_booking | book_as_owner`, each with `fc.string`-derived Idempotency_Keys and a `fc.boolean`-chosen correct/incorrect Owner_Key).
- **Assertion**: after replaying the sequence, for each secret value known to the test harness (the generated Confirmation_Code once extracted from `StderrEmail`, each issued Management_Token, the configured Owner_Key), `JSON.stringify` of every captured `ToolResult` in the run contains that value at most once, and that one occurrence is in the result the design designates as the issuing response.

### Property 2: Strict schemas reject unknown fields

_For any_ `ToolDefinition` in the registry and any valid input object accepted by that tool's schema, adding one additional field under a field name not present in the schema and calling `validate` SHALL return a failing `StrictValidationResult` whose `invalidFields` names that field with reason `UNKNOWN_FIELD`, and SHALL do so without the dispatcher calling the Booking_Engine.

**Validates: Requirements 2.4, 1.3**

- **Test file**: `packages/mcp/src/validation.property.test.ts`
- **Arbitraries**: for each `ToolDefinition`, a small hand-built `fc.record` generator of a minimal valid input (one per tool, derived from its schema's required fields) combined with `fc.object()` to generate the extra field's name and `fc.anything()` for its value.
- **Assertion**: `definition.validate({ ...validInput, [extraField]: extraValue }).ok === false` and `invalidFields` contains an entry for `extraField` with reason `'UNKNOWN_FIELD'`, for every one of the 10 tools, at least 100 runs total.

### Property 3: The error mapping is total and label-stable over the engine's error codes

_For any_ `BookingErrorCode` value and any well-formed `details` object a real engine error of that code can carry (modeled per code: `offsets` for `LOCAL_TIME_AMBIGUOUS`, `earliestStart` for `INSUFFICIENT_LEAD_TIME`, `limit` for `DEADLINE_PASSED`, arbitrary JSON-serializable `details` otherwise), `mapEngineError` SHALL return a `ToolError` whose `code` equals the input `BookingErrorCode` unchanged, whose `nextStep` is a non-empty string, and which never throws.

**Validates: Requirements 8.1, 8.3, 8.4, 8.5, 8.6, 8.8, 8.9, 8.10**

- **Test file**: `packages/mcp/src/error-mapping.property.test.ts`
- **Arbitraries**: `fc.constantFrom(...the ten BookingErrorCode values)` paired with a per-code `fc.record` of a plausible `details` shape (`fc.array(fc.string(), { minLength: 2, maxLength: 2 })` for `offsets`, `fc.string()` for `earliestStart`/`limit`, `fc.dictionary(fc.string(), fc.jsonValue())` for the default case).
- **Assertion**: `mapEngineError({ code, message: fc.string() sample, details }).code === code`; `.nextStep.length > 0`; the call does not throw (wrapped in a `fc.property` body with no `try`/`catch` needed, since a thrown error fails the property on its own). TypeScript's exhaustiveness check over `BookingErrorCode` is the complementary compile-time guarantee that no code is silently unhandled.

Everything else — tool naming conventions, description content, startup sequencing, the exact log line shape, the README's content, the `mcp:barbershop` script, and the end-to-end customer journey — is an enumerable, scripted scenario with no meaningful "for all inputs" statement once the tool set and the barbershop fixture are fixed, and is covered by the unit and integration tests in the Testing Strategy below rather than forced into property form.

## Error Handling

- **The server never invents an engine error code.** Every `ToolError` whose `code` is one of the ten `BookingErrorCode` values is produced by `mapEngineError` from a real `BookingError` the engine returned; `tool-dispatch.ts` never changes that code (Requirement 8.9), including `UNAUTHORIZED`.
- **Validation failures short-circuit before any engine call.** `ToolDefinition.validate` runs first; on failure, `tool-dispatch.ts` returns `invalidInputError(...)` and calls neither `fromJsonSchema`'s AJV check nor the engine (Requirement 2.3, 2.4, 2.5) — the two validation layers are redundant by design (defense in depth), not sequential gates the Agent must pass twice to get a useful error, since Strict_Validation's hand-written messages are more specific than AJV's.
- **Business outcomes are never protocol errors.** `tool-dispatch.ts` always returns a normal MCP tool result with `isError: true` and `structuredContent` set to the `ToolError`, per the v2 SDK's documented pattern (an `isError: true` result the model reads and can act on) — never a JSON-RPC-level error response, so `confirm_booking` returning `UNAUTHORIZED` for a wrong Confirmation_Code looks the same, protocol-wise, as any other business rejection (Requirement 8.2).
- **Unexpected exceptions are caught at the dispatch boundary.** `tool-dispatch.ts` wraps every call to the engine (and to the alternative-slots lookup) in a `try`/`catch`; a caught exception becomes `internalError()` — a fixed message, no stack trace, no exception text, no file path (Requirement 8.7) — and is logged via `logToolCall` with `outcome: 'INTERNAL_ERROR'` only.
- **Startup failures exit before accepting a tool call.** `cli.ts` treats a failed `loadConfig` or a failed `seedDemo` the same way: write the cause to stderr, `process.exit(1)`, and never call `serveStdio` (Requirement 10.3, 10.4) — there is no partial server that accepts some calls before the engine is configured.
- **Email delivery failures never propagate as exceptions.** `StderrEmail.send` catches every failure mode itself and resolves `{ delivered: false, reason }`; the engine already tolerates a failing `EmailPort` (its own `holds.ts` logs `notice_failed` and continues), so this package adds no new failure path, only a new implementation of the same contract (Requirement 9.7, 9.12).

## Testing Strategy

**Unit tests** cover the pure modules in isolation: `tool-registry.test.ts` (every `ToolDefinition` has a non-empty description, an input schema, an output schema, and a snake_case verb-first name — Requirement 11.10), `validation.test.ts` (representative valid/invalid examples per tool), `error-mapping.test.ts` (one example per `BookingErrorCode` plus `INVALID_INPUT`/`INTERNAL_ERROR`, checking the specific `details` and `nextStep` text Requirement 8.4–8.6 call for), `stderr-email.test.ts` (writes go to the injected stream and never to a captured stdout; outbox file is created only when configured; a forced write failure resolves `{ delivered: false }` without throwing), `logging.test.ts` (log entries contain exactly the three documented fields; email masking matches `maskEmail`'s rule), `config-loader.test.ts` (a missing module, a module missing `engineConfig`, and a valid module, against a fixture file).

**Property tests** (fast-check, ≥100 runs each, tagged `Feature: mcp-server, Property N: <text>`) implement the three Correctness Properties above, placed next to the modules they test (`validation.property.test.ts`, `error-mapping.property.test.ts`) except Property 1, which needs the full in-process server and lives under `test/`.

**In-process integration tests** (`test/*.test.ts`) build one `McpServer` wired to a fresh `MemoryStorageAdapter`, a fresh `FixedClock`, and a fresh `StderrEmail` writing to an in-memory `Writable` (so the test can read the Confirmation_Code the way the demo's `CapturingEmail` does), connect an `@modelcontextprotocol/client` `Client` to it over the SDK's `InMemoryTransport` pair (both packages export this transport; no subprocess, no real stdio), and call `listTools`/`callTool` the way an Agent does, against the real `examples/barbershop` `engineConfig` and `seedDemo`:

- `in-process-journey.test.ts` — `list_services` → `get_availability` → `create_booking` → read the code from the captured email → `confirm_booking` → `reschedule_booking` → `cancel_booking` → a new `get_availability` showing the freed slot (Requirement 11.2, 11.3); asserts no Public_Tool result ever contains the Confirmation_Code or the Owner_Key, and the Management_Token appears only in the confirming result (Requirement 11.4).
- `concurrency.test.ts` — two `create_booking` calls for the same slot via `Promise.all` produce exactly one `held` result and one `SLOT_UNAVAILABLE` error (Requirement 11.5).
- `idempotency.test.ts` — repeating `create_booking` with the same key and payload returns the same result and creates one Hold; the same key with a different payload returns `IDEMPOTENCY_KEY_CONFLICT` (Requirement 11.6).
- `hold-expiry.test.ts` — advances the `FixedClock` past `holdDurationMinutes` and asserts `confirm_booking` on that Hold returns `HOLD_EXPIRED`, and that the slot is free again (Requirement 11.7).
- `dst.test.ts` — a Config_Module fixture in a DST time zone (`Europe/Madrid`, reusing the barbershop zone on its real clock-change dates) asserts a fall-back-overlap start returns `LOCAL_TIME_AMBIGUOUS` with two offsets, and a spring-forward-gap start returns `LOCAL_TIME_NONEXISTENT` (Requirement 11.8).
- `owner-tools.test.ts` — with no Owner_Key configured, `listTools` contains no Owner_Tool; with one configured, a wrong `ownerKey` returns `UNAUTHORIZED` and the right one books directly (Requirement 11.9).
- `stdio-smoke.test.ts` — the one process-level test: spawns `bin/server.ts` via `tsx` as a child process with `node:child_process`'s `spawn`, sends a `tools/list` JSON-RPC request on its stdin, asserts every line on stdout parses as a JSON-RPC message (no stray text), and asserts the captured email line (triggered by a scripted `create_booking` + read) appears on stderr, not stdout (Requirement 11.11).

**Fixed clock and no network.** Every test in `packages/mcp` uses `vitest` under `npm test`, injects `FixedClock`, and opens no network connection; `dst.test.ts` and any other zone-sensitive test generate IANA zones and dates explicitly rather than relying on the host machine's time zone, per `testing.md`.

**No weakening of existing tests.** `packages/mcp`'s tests add new files only; they do not modify any file under `packages/core` or `examples/barbershop` (Requirement 11.13).
