import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { createEngine } from '../engine.js';
import type { BookingError, Result } from '../errors.js';
import type { EmailMessage } from '../ports/email.js';
import { isoFromEpoch, transitionArb } from '../test/arbitraries/index.js';
import type { IanaZone, IdempotencyKey, Instant, StaffMemberId } from '../types.js';
import { expandLocalWindow, isAmbiguousLocal, isNonexistentLocal, toZoned } from './index.js';

const SEED = 20_260_410;
const OWNER = 'owner-secret-credential';
const NOW = '2020-01-01T00:00:00Z' as Instant;
const BASE_START = '2025-06-02T10:00:00Z';
const CUSTOMER = { name: 'Zqabcdef Xvghijkl', email: 'qxmnopqr@mail-abcdef.example.com' };

const clock = { now: () => Promise.resolve(NOW) };

function configFor(zone: string) {
  return {
    businessTimeZone: zone,
    staff: [
      {
        id: 'a',
        capacity: 1,
        // Open all day on every weekday, so only the local-time rules can reject a start.
        workingHours: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          dayOfWeek,
          startLocalTime: '00:00',
          endLocalTime: '23:59',
        })),
        timeOff: [],
      },
    ],
    services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
    holidays: [],
    minimumLeadTimeMinutes: 0,
    holdDurationMinutes: 10,
    maxConfirmationAttempts: 5,
    idempotencyKeyRetentionMinutes: 1440,
  };
}

function unwrap<T>(r: Result<T, BookingError>): T {
  if (!r.ok) throw new Error(`unexpected error: ${r.error.code}`);
  return r.value;
}

function offsetSeconds(offset: string): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!m) throw new Error(`bad offset ${offset}`);
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60);
}

/** A local date-time inside a gap or an overlap, with the facts needed to predict the outcome. */
interface BoundaryCase {
  readonly zone: IanaZone;
  readonly kind: 'gap' | 'overlap';
  /** Local wall time as epoch seconds, as if it were UTC. */
  readonly localEpoch: number;
  /** Offset in effect before and after the transition, in seconds. */
  readonly before: number;
  readonly after: number;
  readonly beforeOffset: string;
  readonly afterOffset: string;
  /** "YYYY-MM-DDTHH:mm:ss" */
  readonly local: string;
}

// Only transitions where the offset really changes at the listed instant. The shared
// KNOWN_TRANSITIONS list has two Pacific/Chatham fall-back entries that are off by hours.
const realTransitionArb = transitionArb.filter((tr) => {
  const t = Date.parse(tr.instant) / 1000;
  return (
    unwrap(toZoned(isoFromEpoch(t - 1), tr.zone)).offset !==
    unwrap(toZoned(tr.instant, tr.zone)).offset
  );
});

const boundaryCaseArb: fc.Arbitrary<BoundaryCase> = fc
  .tuple(realTransitionArb, fc.nat({ max: 59 }))
  .map(([tr, pick]) => {
    const t = Date.parse(tr.instant) / 1000;
    const beforeOffset = unwrap(toZoned(isoFromEpoch(t - 1), tr.zone)).offset;
    const afterOffset = unwrap(toZoned(tr.instant, tr.zone)).offset;
    const before = offsetSeconds(beforeOffset);
    const after = offsetSeconds(afterOffset);
    const minutes = Math.abs(after - before) / 60;
    const k = (pick % minutes) * 60;
    const gap = tr.kind === 'spring-forward';
    const localEpoch = gap ? t + before + k : t + after + k;
    return {
      zone: tr.zone,
      kind: gap ? 'gap' : 'overlap',
      localEpoch,
      before,
      after,
      beforeOffset,
      afterOffset,
      local: isoFromEpoch(localEpoch).replace('Z', ''),
    } satisfies BoundaryCase;
  });

// Havana changes clocks at midnight, which is the only way to put an availability bound
// (local midnight of a date) inside a gap or overlap.
const HAVANA = 'America/Havana' as IanaZone;
const MIDNIGHT_CASES = [
  { kind: 'gap', date: '2026-03-08', previous: '2026-03-07' },
  { kind: 'gap', date: '2025-03-09', previous: '2025-03-08' },
  { kind: 'overlap', date: '2026-11-01', previous: '2026-10-31' },
  { kind: 'overlap', date: '2025-11-02', previous: '2025-11-01' },
] as const;

interface Env {
  readonly storage: MemoryStorageAdapter;
  readonly engine: ReturnType<typeof createEngine>;
  readonly emails: EmailMessage[];
  readonly bookingId: string;
}

async function setup(zone: string): Promise<Env> {
  const emails: EmailMessage[] = [];
  const storage = new MemoryStorageAdapter({ clock });
  const engine = createEngine({
    storage,
    clock,
    email: {
      send: (m) => {
        emails.push(m);
        return Promise.resolve({ delivered: true as const });
      },
    },
    ownerCredential: OWNER,
    logSink: () => undefined,
  });
  expect((await engine.loadConfig(configFor(zone))).ok).toBe(true);
  const base = unwrap(
    await engine.bookDirect({
      serviceSequence: ['s'],
      start: BASE_START,
      staffAssignments: ['a'],
      customer: CUSTOMER,
      ownerCredential: OWNER,
      idempotencyKey: 'k-base',
    }),
  );
  return { storage, engine, emails, bookingId: base.bookingId };
}

const WIDE = { start: '2000-01-01T00:00:00Z' as Instant, end: '2100-01-01T00:00:00Z' as Instant };

/** Everything an operation could touch: config, blocks, bookings, holds, idempotency record. */
async function snapshot(env: Env, key: string): Promise<string> {
  return JSON.stringify({
    config: await env.storage.getConfig(),
    blocks: await env.storage.listActiveBlocks('a' as StaffMemberId, WIDE),
    booking: await env.storage.getBooking(env.bookingId as never),
    idempotency: await env.storage.getIdempotencyRecord(key as IdempotencyKey),
    emails: env.emails.length,
  });
}

type StartSite = 'createHold' | 'bookDirect' | 'reschedule';
const SITES: readonly StartSite[] = ['createHold', 'bookDirect', 'reschedule'];

function callSite(
  env: Env,
  site: StartSite,
  start: string,
  key: string,
): Promise<Result<unknown, BookingError>> {
  const common = { serviceSequence: ['s'], staffAssignments: ['a'], customer: CUSTOMER };
  switch (site) {
    case 'createHold':
      return env.engine.createHold({ ...common, start, idempotencyKey: key });
    case 'bookDirect':
      return env.engine.bookDirect({
        ...common,
        start,
        ownerCredential: OWNER,
        idempotencyKey: key,
      });
    case 'reschedule':
      return env.engine.reschedule({
        bookingId: env.bookingId,
        newStart: start,
        ownerCredential: OWNER,
        idempotencyKey: key,
      });
  }
}

function expectRejection(
  r: Result<unknown, BookingError>,
  code: string,
): Record<string, unknown> | undefined {
  expect(r.ok).toBe(false);
  if (r.ok) return undefined;
  expect(r.error.code).toBe(code);
  return r.error.details;
}

describe('Feature: booking-engine-core, Property 10: Nonexistent and ambiguous local times are rejected or require disambiguation', () => {
  it('generates local times that really are in a gap or an overlap', () => {
    fc.assert(
      fc.property(boundaryCaseArb, (c) => {
        const gap = unwrap(isNonexistentLocal(c.local, c.zone));
        const amb = unwrap(isAmbiguousLocal(c.local, c.zone));
        expect(gap).toBe(c.kind === 'gap');
        expect(amb).toBe(c.kind === 'overlap');
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 15.6, 15.7, 20.1, 20.2, 20.3, 20.4, 20.6, 20.7**
   */
  it('hold, direct booking and reschedule starts: gap rejected, overlap needs a valid offset, state untouched', async () => {
    await fc.assert(
      fc.asyncProperty(
        boundaryCaseArb,
        fc.constantFrom(...SITES),
        fc.constantFrom('before', 'after'),
        async (c, site, choice) => {
          const env = await setup(c.zone);
          const key = 'k-op';
          const before = await snapshot(env, key);
          const field = 'start';

          if (c.kind === 'gap') {
            // A gap time is nonexistent with or without an explicit offset.
            for (const value of [c.local, `${c.local}${c.beforeOffset}`]) {
              const d = expectRejection(
                await callSite(env, site, value, key),
                'LOCAL_TIME_NONEXISTENT',
              );
              expect(d?.field).toBe(field);
              expect(d?.value).toBe(value);
              expect(await snapshot(env, key)).toBe(before);
            }
            return;
          }

          // Overlap without an offset: ambiguous, both valid offsets reported.
          const d = expectRejection(
            await callSite(env, site, c.local, key),
            'LOCAL_TIME_AMBIGUOUS',
          );
          expect(d?.field).toBe(field);
          expect(d?.value).toBe(c.local);
          expect(d?.offsets).toEqual([c.beforeOffset, c.afterOffset]);
          expect(await snapshot(env, key)).toBe(before);

          // Offset equal to neither valid offset: validation error naming the valid ones.
          const wrong = ['+14:00', '-12:00', '+09:15'].find(
            (o) => o !== c.beforeOffset && o !== c.afterOffset,
          ) as string;
          const value = `${c.local}${wrong}`;
          const bad = expectRejection(await callSite(env, site, value, key), 'VALIDATION_ERROR');
          expect(bad?.field).toBe(field);
          expect(bad?.offset).toBe(wrong);
          expect(bad?.validOffsets).toEqual([c.beforeOffset, c.afterOffset]);
          expect(await snapshot(env, key)).toBe(before);

          // Offset equal to one of the two: success, exactly that UTC instant.
          const offset = choice === 'before' ? c.beforeOffset : c.afterOffset;
          const seconds = choice === 'before' ? c.before : c.after;
          const ok = await callSite(env, site, `${c.local}${offset}`, key);
          expect(ok.ok).toBe(true);
          const expected = isoFromEpoch(c.localEpoch - seconds);
          const blocks = await env.storage.listActiveBlocks('a' as StaffMemberId, WIDE);
          expect(blocks.map((b) => b.start)).toContain(expected);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 20.5, 20.8**
   */
  it('availability bounds: a start or end date whose local midnight is a gap or overlap is rejected', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...MIDNIGHT_CASES),
        fc.constantFrom('startDate', 'endDate'),
        async (m, which) => {
          // Sanity: the fixture really sits on the boundary.
          expect(unwrap(isNonexistentLocal(`${m.date}T00:00`, HAVANA))).toBe(m.kind === 'gap');
          expect(unwrap(isAmbiguousLocal(`${m.date}T00:00`, HAVANA))).toBe(m.kind === 'overlap');

          const env = await setup(HAVANA);
          const before = await snapshot(env, 'none');
          // endDate is bounded by the midnight that follows it, so use the previous day.
          const input =
            which === 'startDate'
              ? { serviceSequence: ['s'], startDate: m.date, endDate: m.date }
              : { serviceSequence: ['s'], startDate: m.previous, endDate: m.previous };
          const r = await env.engine.getAvailability(input);
          const d = expectRejection(
            r,
            m.kind === 'gap' ? 'LOCAL_TIME_NONEXISTENT' : 'LOCAL_TIME_AMBIGUOUS',
          );
          expect(d?.field).toBe(which);
          expect(d?.value).toBe(`${m.date}T00:00`);
          if (m.kind === 'overlap') expect(d?.offsets).toHaveLength(2);
          expect(await snapshot(env, 'none')).toBe(before);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 15.9, 20.8**
   */
  it('dated Working_Hours expand to real instants: a gap start moves forward, an overlap start takes its first occurrence, ends mirror it', () => {
    fc.assert(
      fc.property(boundaryCaseArb, fc.constantFrom('start', 'end'), (c, side) => {
        const date = c.local.slice(0, 10);
        const hhmm = c.local.slice(11, 16);
        const win = unwrap(
          side === 'start'
            ? expandLocalWindow(date, hhmm, '23:59', c.zone)
            : expandLocalWindow(date, '00:00', hhmm, c.zone),
        );
        expect(win).not.toBeNull();
        if (!win) return;
        // Start uses the offset before the change (gap: first real instant after the
        // gap; overlap: first occurrence). End uses the offset after it.
        const expected = isoFromEpoch(c.localEpoch - (side === 'start' ? c.before : c.after));
        expect(side === 'start' ? win.start : win.end).toBe(expected);
        // Time_Off and Holiday entries are whole dates, so they carry no local time of day.
        // Neither boundary of the window is a nonexistent local time.
        for (const instant of [win.start, win.end]) {
          const local = unwrap(toZoned(instant, c.zone)).dateTime;
          expect(unwrap(isNonexistentLocal(local, c.zone))).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 100 },
    );
  });
});
