import type { Instant } from '@bookbone/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FIXED_INSTANT, FixedClock, SystemClock } from '../src/clocks.js';

describe('FixedClock', () => {
  it('returns the default instant until advanced', async () => {
    const clock = new FixedClock();
    expect(await clock.now()).toBe(DEFAULT_FIXED_INSTANT);
    expect(await clock.now()).toBe(DEFAULT_FIXED_INSTANT);
  });

  it('returns the advanced instant with millisecond precision', async () => {
    const clock = new FixedClock(DEFAULT_FIXED_INSTANT);
    clock.advance(90);
    expect(await clock.now()).toBe('2026-12-07T09:01:30.000Z');
    clock.advance(0.5);
    expect(await clock.now()).toBe('2026-12-07T09:01:30.500Z');
  });

  it('rejects an invalid instant and a non-finite advance', () => {
    expect(() => new FixedClock('not-a-date' as Instant)).toThrow();
    expect(() => new FixedClock().advance(Number.NaN)).toThrow();
  });
});

describe('SystemClock', () => {
  it('returns a UTC instant close to the machine time', async () => {
    const before = Date.now();
    const value = await new SystemClock().now();
    const after = Date.now();
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const parsed = Date.parse(value);
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
  });
});
