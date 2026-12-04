import type { ClockPort, Instant } from '@bookbone/core';

/** Default instant for the demo: Monday 2026-12-07 10:00 in Europe/Madrid (CET). */
export const DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z' as Instant;

function formatInstant(epochMs: number): Instant {
  return new Date(epochMs).toISOString() as Instant;
}

/**
 * A clock that returns the same UTC instant until `advance` is called.
 * Used by the demo and the tests so runs are reproducible.
 */
export class FixedClock implements ClockPort {
  private epochMs: number;

  constructor(initial: Instant = DEFAULT_FIXED_INSTANT) {
    const parsed = Date.parse(initial);
    if (Number.isNaN(parsed)) {
      throw new Error(`FixedClock: invalid instant "${initial}"`);
    }
    this.epochMs = parsed;
  }

  now(): Promise<Instant> {
    return Promise.resolve(formatInstant(this.epochMs));
  }

  /** Moves the clock forward (or backward, if negative) by a number of seconds. */
  advance(seconds: number): void {
    if (!Number.isFinite(seconds)) {
      throw new Error('FixedClock: seconds must be a finite number');
    }
    this.epochMs += seconds * 1000;
  }
}

/**
 * A clock backed by the machine's real time. This is the only place in the
 * example that reads real time, and it does so behind the injected port.
 */
export class SystemClock implements ClockPort {
  now(): Promise<Instant> {
    return Promise.resolve(formatInstant(Date.now()));
  }
}
