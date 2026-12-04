import { randomBytes } from 'node:crypto';
import { ConsoleEmailAdapter, MemoryStorageAdapter, createEngine } from '@bookbone/core';
import type { BookingEngine, ClockPort, EmailPort } from '@bookbone/core';
import { CapturingEmail } from './capturing-email.js';
import { DEFAULT_FIXED_INSTANT, FixedClock, SystemClock } from './clocks.js';

/** Everything the demo and the tests need, wired once. */
export interface LocalRuntime {
  readonly engine: BookingEngine;
  /** The clock given to storage and engine. `advance` exists only on the fixed clock. */
  readonly clock: ClockPort & { advance?(seconds: number): void };
  readonly capturingEmail: CapturingEmail;
  readonly ownerCredential: string;
}

/** Options for `createLocalRuntime`. */
export interface LocalRuntimeOptions {
  /**
   * When true, emails are captured but not written to standard output, so the caller can
   * print them where it wants. Default false: the core console adapter prints each email.
   */
  readonly quietEmail?: boolean;
}

const silentEmail: EmailPort = { send: () => Promise.resolve({ delivered: true }) };

/**
 * Builds the local runtime: in-memory storage, console email (captured), and a
 * fixed clock unless `BOOKBONE_DEMO_CLOCK=system`. Opens no network connection
 * and reads no cloud credential.
 */
export function createLocalRuntime(options: LocalRuntimeOptions = {}): LocalRuntime {
  const clock =
    process.env['BOOKBONE_DEMO_CLOCK'] === 'system'
      ? new SystemClock()
      : new FixedClock(DEFAULT_FIXED_INSTANT);
  const capturingEmail = new CapturingEmail(
    options.quietEmail === true ? silentEmail : new ConsoleEmailAdapter(),
  );
  const configuredKey = process.env['BOOKBONE_OWNER_API_KEY']?.trim();
  const ownerCredential =
    configuredKey !== undefined && configuredKey !== ''
      ? configuredKey
      : randomBytes(16).toString('hex');
  const storage = new MemoryStorageAdapter({ clock });
  const engine = createEngine({ storage, clock, email: capturingEmail, ownerCredential });
  return { engine, clock, capturingEmail, ownerCredential };
}
