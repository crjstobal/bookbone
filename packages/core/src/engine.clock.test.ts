// Unit tests for clock handling and machine time-zone independence
// (Req 15.10, 17.2, 17.3, 17.4, 17.5, 17.6). No test reads the system clock.
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from './adapters/memory-storage.js';
import { createEngine, type BookingEngine } from './engine.js';
import type { BookingError, Result } from './errors.js';
import type { ClockPort } from './ports/clock.js';
import type { EmailPort } from './ports/email.js';
import type { Instant } from './types.js';

const OWNER = 'owner-secret';
// 2026-06-01 is a Monday; Madrid is UTC+2 in June, so 09:00 local = 07:00Z.
const START = '2026-06-01T07:00:00Z';

const config = {
  businessTimeZone: 'Europe/Madrid',
  staff: [
    {
      id: 'a',
      capacity: 1,
      workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '17:00' }],
      timeOff: [],
    },
  ],
  services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
  holidays: [],
  minimumLeadTimeMinutes: 60,
  holdDurationMinutes: 10,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 120,
  idempotencyKeyRetentionMinutes: 1440,
};

const email: EmailPort = { send: () => Promise.resolve({ delivered: true as const }) };

/** A clock the test moves by hand. It never waits and never reads the machine time. */
function fakeClock(initial: string) {
  let current = Date.parse(initial);
  const clock: ClockPort = {
    now: () => Promise.resolve(new Date(current).toISOString().replace('.000Z', 'Z') as Instant),
  };
  return {
    clock,
    set: (iso: string) => {
      current = Date.parse(iso);
    },
    advanceSeconds: (s: number) => {
      current += s * 1000;
    },
  };
}

const failingClock: ClockPort = { now: () => Promise.reject(new Error('clock down')) };

let keyCounter = 0;
const key = () => `k-${++keyCounter}`;
const holdInput = (over: Record<string, unknown> = {}) => ({
  serviceSequence: ['s'],
  start: START,
  staffAssignments: ['a'],
  customer: { name: 'Ana Perez', email: 'ana@example.com' },
  idempotencyKey: key(),
  ...over,
});

async function setup(initialNow: string) {
  const clk = fakeClock(initialNow);
  const storage = new MemoryStorageAdapter();
  const engine = createEngine({
    storage,
    clock: clk.clock,
    email,
    ownerCredential: OWNER,
    logSink: () => undefined,
  });
  expect((await engine.loadConfig(config)).ok).toBe(true);
  return { ...clk, storage, engine };
}

/** Deep copy of every storage collection (the optional storage clock is not state). */
function snapshot(storage: MemoryStorageAdapter): unknown {
  const state = Object.entries(storage as unknown as Record<string, unknown>).filter(
    ([k]) => k !== 'clock',
  );
  return structuredClone(Object.fromEntries(state));
}

function failure(r: Result<unknown, BookingError>): BookingError {
  if (r.ok) throw new Error('expected a failure');
  return r.error;
}

describe('fake clock', () => {
  it('moves the hold expiry boundary without any real wait (Req 17.2, 17.3)', async () => {
    const env = await setup('2026-06-01T05:00:00Z');
    const hold = await env.engine.createHold(holdInput());
    expect(hold.ok).toBe(true);
    if (!hold.ok) return;

    // One second before expiry (05:10:00Z) the hold is still confirmable.
    env.advanceSeconds(10 * 60 - 1);
    const early = await env.engine.confirmHold({
      holdId: hold.value.holdId,
      ownerCredential: OWNER,
      idempotencyKey: key(),
    });
    expect(early.ok).toBe(true);

    // A second hold on another day-slot expires exactly at the expiry instant.
    env.set('2026-06-01T05:00:00Z');
    const second = await env.engine.createHold(
      holdInput({ start: '2026-06-01T08:00:00Z', idempotencyKey: key() }),
    );
    if (!second.ok) throw new Error(JSON.stringify(second));
    env.advanceSeconds(10 * 60);
    const late = await env.engine.confirmHold({
      holdId: second.value.holdId,
      ownerCredential: OWNER,
      idempotencyKey: key(),
    });
    expect(failure(late).code).toBe('HOLD_EXPIRED');
  });

  it('frees an expired hold slot for a new request (Req 17.2)', async () => {
    const env = await setup('2026-06-01T05:00:00Z');
    expect((await env.engine.createHold(holdInput())).ok).toBe(true);
    const blocked = await env.engine.createHold(holdInput({ idempotencyKey: key() }));
    expect(failure(blocked).code).toBe('SLOT_UNAVAILABLE');
    env.advanceSeconds(10 * 60);
    expect((await env.engine.createHold(holdInput({ idempotencyKey: key() }))).ok).toBe(true);
  });
});

describe('failing clock', () => {
  it('rejects every operation with clock_failure and leaves storage unchanged (Req 17.6)', async () => {
    const env = await setup('2026-06-01T03:00:00Z');
    const hold = await env.engine.createHold(holdInput());
    if (!hold.ok) throw new Error('hold failed');
    const booked = await env.engine.bookDirect({
      ...holdInput({ start: '2026-06-01T08:00:00Z' }),
      ownerCredential: OWNER,
    });
    if (!booked.ok) throw new Error('book failed');

    const broken: BookingEngine = createEngine({
      storage: env.storage,
      clock: failingClock,
      email,
      ownerCredential: OWNER,
      logSink: () => undefined,
    });
    const before = snapshot(env.storage);

    const calls: Record<string, Promise<Result<unknown, BookingError>>> = {
      createHold: broken.createHold(holdInput({ start: '2026-06-01T09:00:00Z' })),
      confirmHold: broken.confirmHold({
        holdId: hold.value.holdId,
        ownerCredential: OWNER,
        idempotencyKey: key(),
      }),
      bookDirect: broken.bookDirect({
        ...holdInput({ start: '2026-06-01T10:00:00Z' }),
        ownerCredential: OWNER,
      }),
      cancelHold: broken.cancel({
        id: hold.value.holdId,
        ownerCredential: OWNER,
        idempotencyKey: key(),
      }),
      cancelBooking: broken.cancel({
        id: booked.value.bookingId,
        ownerCredential: OWNER,
        idempotencyKey: key(),
      }),
      reschedule: broken.reschedule({
        bookingId: booked.value.bookingId,
        newStart: '2026-06-01T11:00:00Z',
        ownerCredential: OWNER,
        idempotencyKey: key(),
      }),
      getAvailability: broken.getAvailability({
        serviceSequence: ['s'],
        startDate: '2026-06-01',
        endDate: '2026-06-01',
      }),
    };

    for (const [name, pending] of Object.entries(calls)) {
      const error = failure(await pending);
      expect(error.code, name).toBe('VALIDATION_ERROR');
      expect(error.details?.cause, name).toBe('clock_failure');
    }
    expect(snapshot(env.storage)).toEqual(before);
  });

  it('does not fall back to the machine clock when the injected clock is invalid (Req 17.6)', async () => {
    const env = await setup('2026-06-01T03:00:00Z');
    const garbage: ClockPort = { now: () => Promise.resolve('not-an-instant' as Instant) };
    const engine = createEngine({
      storage: env.storage,
      clock: garbage,
      email,
      ownerCredential: OWNER,
      logSink: () => undefined,
    });
    const before = snapshot(env.storage);
    const error = failure(await engine.createHold(holdInput()));
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details?.cause).toBe('clock_failure');
    expect(snapshot(env.storage)).toEqual(before);
  });
});

describe('machine time zone independence', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  /** Lead-time, expiry and deadline boundaries, reduced to codes and instants. */
  async function scenario(): Promise<unknown> {
    const out: unknown[] = [];

    // Lead time: earliest = now + 60 min. Equality is accepted, one second less is not.
    const lead = await setup('2026-06-01T06:00:00Z');
    const atLead = await lead.engine.createHold(holdInput());
    out.push(['lead-equal', atLead.ok]);
    const lead2 = await setup('2026-06-01T06:00:01Z');
    const afterLead = failure(await lead2.engine.createHold(holdInput()));
    out.push(['lead-late', afterLead.code, afterLead.details?.earliestStart]);

    // Expiry: held at 05:00Z for 10 minutes.
    for (const at of ['2026-06-01T05:09:59Z', '2026-06-01T05:10:00Z']) {
      const env = await setup('2026-06-01T05:00:00Z');
      const hold = await env.engine.createHold(holdInput());
      if (!hold.ok) throw new Error('hold failed');
      env.set(at);
      const r = await env.engine.confirmHold({
        holdId: hold.value.holdId,
        ownerCredential: OWNER,
        idempotencyKey: key(),
      });
      out.push(['expiry', at, r.ok ? 'ok' : r.error.code]);
    }

    // Deadline: cancellation limit = start - 120 min = 05:00:00Z.
    for (const at of ['2026-06-01T05:00:00Z', '2026-06-01T05:00:01Z']) {
      const env = await setup('2026-06-01T03:00:00Z');
      const booked = await env.engine.bookDirect({ ...holdInput(), ownerCredential: OWNER });
      if (!booked.ok) throw new Error('book failed');
      env.set(at);
      const r = await env.engine.cancel({
        id: booked.value.bookingId,
        ownerCredential: OWNER,
        idempotencyKey: key(),
      });
      out.push(['deadline', at, r.ok ? 'ok' : r.error.code, r.ok ? '' : r.error.details?.limit]);
    }
    return out;
  }

  it('gives identical lead-time, expiry and deadline results under UTC, Europe/Madrid and Pacific/Kiritimati (Req 15.10, 17.4, 17.5)', async () => {
    const results = new Map<string, unknown>();
    const offsets = new Map<string, number>();
    for (const tz of ['UTC', 'Europe/Madrid', 'Pacific/Kiritimati']) {
      process.env.TZ = tz;
      // Prove the machine zone really changed (minutes behind UTC, so Kiritimati is -840).
      offsets.set(tz, new Date(2026, 5, 1, 12).getTimezoneOffset());
      results.set(tz, await scenario());
    }
    expect(offsets.get('UTC')).toBe(0);
    expect(offsets.get('Europe/Madrid')).toBe(-120);
    expect(offsets.get('Pacific/Kiritimati')).toBe(-840);

    const utc = results.get('UTC');
    expect(results.get('Europe/Madrid')).toEqual(utc);
    expect(results.get('Pacific/Kiritimati')).toEqual(utc);
    expect(utc).toEqual([
      ['lead-equal', true],
      ['lead-late', 'INSUFFICIENT_LEAD_TIME', '2026-06-01T07:00:01Z'],
      ['expiry', '2026-06-01T05:09:59Z', 'ok'],
      ['expiry', '2026-06-01T05:10:00Z', 'HOLD_EXPIRED'],
      ['deadline', '2026-06-01T05:00:00Z', 'ok', ''],
      ['deadline', '2026-06-01T05:00:01Z', 'DEADLINE_PASSED', '2026-06-01T05:00:00Z'],
    ]);
  });
});
