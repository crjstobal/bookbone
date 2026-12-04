// Shared helpers for the cross-module tests of @bookbone/mcp. Each call to `createTestPair` builds a
// fresh in-process server and client joined by the SDK's InMemoryTransport, so tests share no state.
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Instant } from '@bookbone/core';
import { loadConfigModule, loadSeedModule } from '../src/config-loader.js';
import type { LoadedConfig, SeedDemo } from '../src/config-loader.js';
import { createBookboneServer } from '../src/mcp-binding.js';
import { DEFAULT_FIXED_INSTANT, FixedClock, createLocalRuntime } from '../src/runtime.js';
import type { LocalRuntime } from '../src/runtime.js';
import { StderrEmail } from '../src/stderr-email.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Repository root, resolved from this file so tests do not depend on the working directory. */
export const REPO_ROOT = resolve(here, '../../..');
/** Absolute paths of the real barbershop modules. They are loaded by path, never imported. */
export const BARBERSHOP_CONFIG_PATH = resolve(
  REPO_ROOT,
  'examples/barbershop/src/bookbone.config.ts',
);
export const BARBERSHOP_SEED_PATH = resolve(REPO_ROOT, 'examples/barbershop/src/seed.ts');

/** Loads the barbershop Config_Module through `config-loader.ts` and throws on failure. */
export async function loadBarbershopConfig(
  path: string = BARBERSHOP_CONFIG_PATH,
): Promise<LoadedConfig> {
  const loaded = await loadConfigModule(path);
  if (!loaded.ok) throw new Error(`test setup: ${loaded.error}`);
  return loaded.value;
}

/** Loads the barbershop Seed_Module through `config-loader.ts` and throws on failure. */
export async function loadBarbershopSeed(path: string = BARBERSHOP_SEED_PATH): Promise<SeedDemo> {
  const loaded = await loadSeedModule(path);
  if (!loaded.ok) throw new Error(`test setup: ${loaded.error}`);
  return loaded.value;
}

/** An in-memory stand-in for standard error. Collects everything the Stderr_Email adapter writes. */
export class CapturedStream extends Writable {
  readonly #chunks: string[] = [];

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.#chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    callback();
  }

  /** Everything written so far. */
  text(): string {
    return this.#chunks.join('');
  }
}

const CODE_PATTERN = /Your confirmation code is (\S+?)\. /g;

/**
 * Reads confirmation codes out of the captured email text. Returns every code in order of sending.
 * The customer's code only ever reaches the email body, so this is how tests play the customer.
 */
export function confirmationCodes(captured: CapturedStream): string[] {
  return [...captured.text().matchAll(CODE_PATTERN)].map((m) => m[1] ?? '');
}

/** The most recent confirmation code. Throws if no email carrying one has been captured. */
export function latestConfirmationCode(captured: CapturedStream): string {
  const codes = confirmationCodes(captured);
  const last = codes[codes.length - 1];
  if (last === undefined || last === '') {
    throw new Error('test helper: no confirmation code found in the captured email');
  }
  return last;
}

export interface TestPairOptions {
  /** The Owner_Key. Omit (or pass '') to start without Owner_Tools. */
  readonly ownerKey?: string;
  /** A test-owned clock. Defaults to a fresh `FixedClock` at the demo instant. */
  readonly clock?: FixedClock;
  /** Starting instant for the default clock. Ignored when `clock` is given. */
  readonly initialInstant?: Instant;
  /** Absolute path of the Config_Module. Defaults to the barbershop config. */
  readonly configPath?: string;
  /** Absolute path of the Seed_Module. Defaults to the barbershop seed. Ignored when `seed` is false. */
  readonly seedPath?: string;
  /** Whether to seed the demo data. Defaults to true. */
  readonly seed?: boolean;
}

export interface TestPair {
  readonly client: Client;
  readonly runtime: LocalRuntime;
  readonly clock: FixedClock;
  readonly config: LoadedConfig;
  /** Receives the emails the engine sends. */
  readonly captured: CapturedStream;
  /** The Owner_Key given to the server ('' when none). */
  readonly ownerKey: string;
  /** Calls a tool and parses its result. */
  call(name: string, args: Record<string, unknown>): Promise<ToolCallOutcome>;
  /** Names of the tools the server lists. */
  listToolNames(): Promise<string[]>;
  /** Closes the client and the server. Safe to call more than once. */
  close(): Promise<void>;
}

/**
 * Builds a fresh in-process pair: runtime (memory storage, test clock, captured email), the
 * server from `mcp-binding.ts`, and a client over `InMemoryTransport`. The environment given to
 * the runtime is empty, so the real `process.env` never leaks into a test.
 */
export async function createTestPair(options: TestPairOptions = {}): Promise<TestPair> {
  const ownerKey = options.ownerKey ?? '';
  const clock = options.clock ?? new FixedClock(options.initialInstant ?? DEFAULT_FIXED_INSTANT);
  const captured = new CapturedStream();
  const email = new StderrEmail({ stderrStream: captured });
  // Same rule as the CLI: when seeding with no Owner_Key, the engine gets a throwaway credential
  // that nobody sees. The server still gets the configured key ('' means no Owner_Tools).
  const seed = options.seed ?? true;
  const engineKey = ownerKey !== '' || !seed ? ownerKey : randomBytes(16).toString('hex');
  const env: Record<string, string> = engineKey === '' ? {} : { BOOKBONE_OWNER_API_KEY: engineKey };
  const runtime = createLocalRuntime({ clock, email, env });

  const config = await loadBarbershopConfig(options.configPath);
  const loadedConfig = await runtime.engine.loadConfig(config.engineConfig);
  if (!loadedConfig.ok) {
    throw new Error(`test setup: engine.loadConfig failed: ${loadedConfig.error.code}`);
  }

  if (seed) {
    const seedDemo = await loadBarbershopSeed(options.seedPath);
    const seeded = await seedDemo(runtime.engine, runtime.ownerCredential);
    if (!seeded.ok) throw new Error(`test setup: seedDemo failed: ${seeded.error.code}`);
  }

  const server = createBookboneServer(runtime.engine, config, ownerKey);
  const client = new Client({ name: 'bookbone-mcp-test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  let closed = false;
  return {
    client,
    runtime,
    clock,
    config,
    captured,
    ownerKey,
    call: (name, args) => callTool(client, name, args),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name),
    close: async () => {
      if (closed) return;
      closed = true;
      await client.close();
      await server.close();
    },
  };
}

/** A parsed tool result. */
export interface ToolCallOutcome {
  /** True when the server answered with a Tool_Error (a business outcome, not a protocol error). */
  readonly isError: boolean;
  /** The `structuredContent` of the result: the tool output, or the ToolError when `isError`. */
  readonly data: Record<string, unknown>;
  /** The whole result serialized as JSON, for checks that a secret appears nowhere in it. */
  readonly serialized: string;
}

/** Calls a tool and returns its structured content. Throws when the result has none. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallOutcome> {
  const result = await client.callTool({ name, arguments: args });
  const data = result['structuredContent'];
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(`test helper: tool "${name}" returned no structuredContent`);
  }
  return {
    isError: result['isError'] === true,
    data: data as Record<string, unknown>,
    serialized: JSON.stringify(result),
  };
}

/** Reads a string field from a parsed result. Throws with the field name when it is missing. */
export function stringField(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  if (typeof value !== 'string') {
    throw new Error(`test helper: expected string field "${field}" in ${JSON.stringify(data)}`);
  }
  return value;
}

/** One slot as returned by `get_availability`. */
export interface SlotOut {
  readonly start: string;
  readonly end: string;
  readonly staffAssignments: readonly string[];
}

/** Calls `get_availability` and returns the slots. Throws on a Tool_Error. */
export async function getSlots(
  pair: Pick<TestPair, 'call'>,
  args: {
    readonly serviceSequence: readonly string[];
    readonly startDate: string;
    readonly endDate: string;
    readonly staffMemberId?: string;
    readonly limit?: number;
  },
): Promise<SlotOut[]> {
  const out = await pair.call('get_availability', { ...args });
  if (out.isError) throw new Error(`test helper: get_availability failed: ${out.serialized}`);
  const slots = out.data['slots'];
  if (!Array.isArray(slots)) throw new Error('test helper: get_availability returned no slots');
  return slots as SlotOut[];
}

/** A customer that passes validation. */
export const TEST_CUSTOMER = { name: 'Test Customer', email: 'customer@example.com' } as const;
