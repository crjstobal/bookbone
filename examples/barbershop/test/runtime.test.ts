import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

describe('createLocalRuntime clock', () => {
  it('uses the FixedClock at the default instant when unset', async () => {
    const runtime = createLocalRuntime();
    expect(runtime.clock).toBeInstanceOf(FixedClock);
    expect(await runtime.clock.now()).toBe(DEFAULT_FIXED_INSTANT);
  });

  it.each(['fixed', '', 'SYSTEM', 'other'])(
    'uses the FixedClock for BOOKBONE_DEMO_CLOCK=%j',
    (value) => {
      process.env['BOOKBONE_DEMO_CLOCK'] = value;
      expect(createLocalRuntime().clock).toBeInstanceOf(FixedClock);
    },
  );

  it('uses the SystemClock only for "system"', () => {
    process.env['BOOKBONE_DEMO_CLOCK'] = 'system';
    expect(createLocalRuntime().clock).toBeInstanceOf(SystemClock);
  });
});

describe('createLocalRuntime owner credential', () => {
  it('uses the configured BOOKBONE_OWNER_API_KEY, trimmed', () => {
    process.env['BOOKBONE_OWNER_API_KEY'] = '  my-owner-key  ';
    expect(createLocalRuntime().ownerCredential).toBe('my-owner-key');
  });

  it.each(['', '   '])('generates a credential when the key is %j', (value) => {
    process.env['BOOKBONE_OWNER_API_KEY'] = value;
    expect(createLocalRuntime().ownerCredential).toMatch(/^[0-9a-f]{32}$/);
  });

  it('generates distinct credentials of at least 128 bits when unset', () => {
    const first = createLocalRuntime().ownerCredential;
    const second = createLocalRuntime().ownerCredential;
    expect(first).toMatch(/^[0-9a-f]{32,}$/);
    expect(second).toMatch(/^[0-9a-f]{32,}$/);
    expect(first).not.toBe(second);
  });

  it('exposes the engine and a capturing email with no messages yet', () => {
    const runtime = createLocalRuntime();
    expect(runtime.engine).toBeDefined();
    expect(runtime.capturingEmail.messages).toEqual([]);
  });
});
