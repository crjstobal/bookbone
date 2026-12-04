import { MemoryStorageAdapter, createEngine } from '@bookbone/core';
import type { BookingEngine, ClockPort, EmailPort, Instant } from '@bookbone/core';
import { StderrEmail } from './stderr-email.js';
import type { StderrEmailOptions } from './stderr-email.js';

/** Fixed demo instant: Monday 2026-12-07 10:00 in Europe/Madrid (CET). */
export const DEFAULT_FIXED_INSTANT = '2026-12-07T09:00:00.000Z' as Instant;

function formatInstant(epochMs: number): Instant {
  return new Date(epochMs).toISOString() as Instant;
}

/** A clock that returns the same UTC instant until `advance` is called. */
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

/** A clock backed by the machine's real time, behind the injected clock port. */
export class SystemClock implements ClockPort {
  now(): Promise<Instant> {
    return Promise.resolve(formatInstant(Date.now()));
  }
}

/** Everything the server needs, wired once. */
export interface LocalRuntime {
  readonly engine: BookingEngine;
  /** The clock given to storage and engine. `advance` exists only on the fixed clock. */
  readonly clock: ClockPort & { advance?(seconds: number): void };
  /** The Owner_Key from the environment. An empty string means "no Owner_Key configured". */
  readonly ownerCredential: string;
}

/** Test seams. Defaults match the real runtime. */
export interface LocalRuntimeOptions {
  readonly clock?: ClockPort & { advance?(seconds: number): void };
  readonly email?: EmailPort;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stderrStream?: NodeJS.WritableStream;
}

/**
 * Builds the local runtime: in-memory storage, Stderr_Email, and a fixed clock
 * unless `BOOKBONE_DEMO_CLOCK=system`. Opens no network connection and reads no
 * cloud credential. Works with an empty environment.
 */
export function createLocalRuntime(options: LocalRuntimeOptions = {}): LocalRuntime {
  const env = options.env ?? process.env;
  const clock =
    options.clock ??
    (env['BOOKBONE_DEMO_CLOCK'] === 'system' ? new SystemClock() : new FixedClock());
  const ownerCredential = env['BOOKBONE_OWNER_API_KEY']?.trim() ?? '';

  let email = options.email;
  if (email === undefined) {
    const emailOptions: { outboxFilePath?: string; stderrStream?: NodeJS.WritableStream } = {};
    const outbox = env['BOOKBONE_MCP_OUTBOX_FILE'];
    if (outbox !== undefined && outbox !== '') {
      emailOptions.outboxFilePath = outbox;
    }
    if (options.stderrStream !== undefined) {
      emailOptions.stderrStream = options.stderrStream;
    }
    email = new StderrEmail(emailOptions as StderrEmailOptions);
  }

  const storage = new MemoryStorageAdapter({ clock });
  const engine = createEngine({ storage, clock, email, ownerCredential });
  return { engine, clock, ownerCredential };
}
