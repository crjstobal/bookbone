import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineConfig } from '../src/bookbone.config.js';
import { DEFAULT_FIXED_INSTANT, FixedClock, SystemClock } from '../src/clocks.js';
import { createLocalRuntime } from '../src/runtime.js';

const VARS = ['BOOKBONE_DEMO_CLOCK', 'BOOKBONE_OWNER_API_KEY'] as const;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of VARS) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of VARS) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('createLocalRuntime', () => {
  it('returns an engine that accepts the restaurant config', async () => {
    const runtime = createLocalRuntime();
    const loaded = await runtime.engine.loadConfig(engineConfig);
    expect(loaded.ok).toBe(true);
    expect(runtime.capturingEmail.messages).toEqual([]);
  });

  it('uses the FixedClock at the Demo_Instant by default', async () => {
    const runtime = createLocalRuntime();
    expect(runtime.clock).toBeInstanceOf(FixedClock);
    expect(await runtime.clock.now()).toBe(DEFAULT_FIXED_INSTANT);
  });

  it('uses the SystemClock only for BOOKBONE_DEMO_CLOCK=system', () => {
    process.env['BOOKBONE_DEMO_CLOCK'] = 'system';
    expect(createLocalRuntime().clock).toBeInstanceOf(SystemClock);
  });

  it('uses the configured owner key, trimmed, else a random 128-bit hex key', () => {
    process.env['BOOKBONE_OWNER_API_KEY'] = '  my-owner-key  ';
    expect(createLocalRuntime().ownerCredential).toBe('my-owner-key');
    delete process.env['BOOKBONE_OWNER_API_KEY'];
    const first = createLocalRuntime().ownerCredential;
    const second = createLocalRuntime().ownerCredential;
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
  });
});
