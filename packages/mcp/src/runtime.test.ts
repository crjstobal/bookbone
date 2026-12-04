import { describe, expect, it } from 'vitest';
import { DEFAULT_FIXED_INSTANT, FixedClock, createLocalRuntime } from './runtime.js';

describe('createLocalRuntime', () => {
  it('builds with an empty environment and uses the fixed clock', async () => {
    const runtime = createLocalRuntime({ env: {} });
    expect(await runtime.clock.now()).toBe(DEFAULT_FIXED_INSTANT);
    expect(runtime.ownerCredential).toBe('');
    expect(runtime.engine).toBeDefined();
  });

  it.each(['', 'fixed', 'SYSTEM', 'anything'])(
    'uses the fixed instant when BOOKBONE_DEMO_CLOCK is %j',
    async (value) => {
      const runtime = createLocalRuntime({ env: { BOOKBONE_DEMO_CLOCK: value } });
      expect(await runtime.clock.now()).toBe(DEFAULT_FIXED_INSTANT);
      expect(typeof runtime.clock.advance).toBe('function');
    },
  );

  it('uses the system clock when BOOKBONE_DEMO_CLOCK is system', async () => {
    const runtime = createLocalRuntime({ env: { BOOKBONE_DEMO_CLOCK: 'system' } });
    const before = Date.now();
    const now = Date.parse(await runtime.clock.now());
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThan(before + 5000);
    expect(runtime.clock.advance).toBeUndefined();
  });

  it.each(['', '   ', '\t\n '])('gives an empty credential for blank key %j', (key) => {
    const runtime = createLocalRuntime({ env: { BOOKBONE_OWNER_API_KEY: key } });
    expect(runtime.ownerCredential).toBe('');
  });

  it('passes a set owner key through, trimmed', () => {
    const runtime = createLocalRuntime({ env: { BOOKBONE_OWNER_API_KEY: '  secret-key  ' } });
    expect(runtime.ownerCredential).toBe('secret-key');
  });

  it('honours an injected clock', async () => {
    const clock = new FixedClock('2030-01-01T00:00:00.000Z' as never);
    const runtime = createLocalRuntime({ env: {}, clock });
    expect(runtime.clock).toBe(clock);
    expect(await runtime.clock.now()).toBe('2030-01-01T00:00:00.000Z');
  });
});
