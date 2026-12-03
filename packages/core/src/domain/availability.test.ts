import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import type { ClockPort } from '../ports/clock.js';
import type { EngineConfig, HoldId, Instant } from '../types.js';
import { transitionArb } from '../test/arbitraries/index.js';
import { toZoned } from '../time/index.js';
import { getAvailability } from './availability.js';

const t = (v: string) => v as Instant;
const fixedClock = (now: string): ClockPort => ({ now: () => Promise.resolve(t(now)) });

// 2026-06-01 is a Monday; Madrid is UTC+2 in June.
function config(over: Record<string, unknown> = {}): EngineConfig {
  const hours = [1, 2, 3, 4, 5].map((d) => ({
    dayOfWeek: d,
    startLocalTime: '09:00',
    endLocalTime: '11:00',
  }));
  return {
    businessTimeZone: 'Europe/Madrid',
    services: [
      { id: 'cut', durationMinutes: 30, bufferMinutes: 15, eligibleStaff: ['ana', 'bo'] },
      { id: 'dye', durationMinutes: 60, bufferMinutes: 0, eligibleStaff: ['ana'] },
    ],
    staff: [
      { id: 'ana', capacity: 1, workingHours: hours, timeOff: [] },
      { id: 'bo', capacity: 1, workingHours: hours, timeOff: [] },
    ],
    holidays: [],
    minimumLeadTimeMinutes: 0,
    holdDurationMinutes: 15,
    maxConfirmationAttempts: 5,
    idempotencyKeyRetentionMinutes: 60,
    ...over,
  } as unknown as EngineConfig;
}

async function setup(cfg: EngineConfig = config()) {
  const storage = new MemoryStorageAdapter();
  await storage.putConfig(cfg);
  return storage;
}

const req = (over: Record<string, unknown> = {}) => ({
  serviceSequence: ['cut'],
  startDate: '2026-06-01',
  endDate: '2026-06-01',
  ...over,
});

const NOW = '2026-05-01T00:00:00Z';

describe('getAvailability', () => {
  it('returns UTC slots per eligible staff, honoring containment without buffer (Req 2.1, 2.2, 3.4)', async () => {
    const storage = await setup();
    const r = await getAvailability(
      { storage, clock: fixedClock(NOW) },
      req({ staffMemberId: 'ana' }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 09:00-11:00 local = 07:00-09:00Z; last 30-min start at 10:30 local (buffer may overrun).
    expect(r.value.map((s) => s.start)).toEqual([
      '2026-06-01T07:00:00Z',
      '2026-06-01T07:15:00Z',
      '2026-06-01T07:30:00Z',
      '2026-06-01T07:45:00Z',
      '2026-06-01T08:00:00Z',
      '2026-06-01T08:15:00Z',

      '2026-06-01T08:30:00Z',
    ]);
    expect(r.value[0]?.end).toBe('2026-06-01T07:30:00Z');
    expect(r.value[0]?.businessTimeZone).toBe('Europe/Madrid');
    expect(r.value[0]?.blocks[0]?.end).toBe('2026-06-01T07:45:00Z');
  });

  it('returns both eligible staff when unfiltered, and only one when filtered (Req 2.4, 2.5)', async () => {
    const storage = await setup();
    const deps = { storage, clock: fixedClock(NOW) };
    const all = await getAvailability(deps, req());
    expect(all.ok && all.value.filter((s) => s.start === '2026-06-01T07:00:00Z').length).toBe(2);
    const dye = await getAvailability(deps, req({ serviceSequence: ['dye'] }));
    expect(dye.ok && new Set(dye.value.map((s) => s.staffMemberId))).toEqual(new Set(['ana']));
  });

  it('rejects unknown service, ineligible staff, reversed and oversized intervals (Req 2.6, 2.7, 2.10, 2.11)', async () => {
    const storage = await setup();
    const deps = { storage, clock: fixedClock(NOW) };
    const unknown = await getAvailability(deps, req({ serviceSequence: ['nope'] }));
    expect(!unknown.ok && unknown.error.details?.serviceId).toBe('nope');
    const staff = await getAvailability(
      deps,
      req({ serviceSequence: ['dye'], staffMemberId: 'bo' }),
    );
    expect(!staff.ok && staff.error.details?.staffMemberId).toBe('bo');
    const reversed = await getAvailability(
      deps,
      req({ startDate: '2026-06-02', endDate: '2026-06-01' }),
    );
    expect(!reversed.ok && reversed.error.details?.reason).toBe('INVALID_INTERVAL');
    const long = await getAvailability(deps, req({ endDate: '2026-07-02' }));
    expect(!long.ok && long.error.details?.reason).toBe('INTERVAL_EXCEEDED');
  });

  it('excludes slots overlapping active blocks but allows touching ones (Req 2.3, 3.2, 3.3)', async () => {
    const storage = await setup();
    await storage.claim([
      {
        staffMemberId: 'ana' as never,
        start: t('2026-06-01T07:30:00Z'),
        end: t('2026-06-01T08:00:00Z'),
        holdOrBookingId: 'b1' as never,
      },
    ]);
    const r = await getAvailability(
      { storage, clock: fixedClock(NOW) },
      req({ staffMemberId: 'ana' }),
    );
    const starts = r.ok ? r.value.map((s) => s.start) : [];
    // A 07:00 block runs to 07:45 with its buffer and overlaps [07:30,08:00).
    expect(starts).not.toContain('2026-06-01T07:00:00Z');
    expect(starts).not.toContain('2026-06-01T07:45:00Z');
    // 08:00 touches the end of the existing block.
    expect(starts).toContain('2026-06-01T08:00:00Z');
  });

  it('treats an expired hold as released using the clock instant (Req 10.2)', async () => {
    const storage = await setup();
    const block = {
      staffMemberId: 'ana' as never,
      start: t('2026-06-01T07:00:00Z'),
      end: t('2026-06-01T09:00:00Z'),
      holdOrBookingId: 'h1' as HoldId,
    };
    await storage.claim([block]);
    await storage.putHold({
      id: 'h1' as HoldId,
      serviceSequence: [],
      blocks: [],
      customer: { name: 'x', email: 'x@y.zz' },
      status: 'held',
      createdAt: t('2026-05-01T00:00:00Z'),
      expiresAt: t('2026-05-01T00:15:00Z'),
      confirmationCodeHash: 'h',
      failedAttempts: 0,
    });
    const filter = req({ staffMemberId: 'ana' });
    const before = await getAvailability(
      { storage, clock: fixedClock('2026-05-01T00:14:59Z') },
      filter,
    );
    expect(before.ok && before.value.length).toBe(0);
    const atExpiry = await getAvailability(
      { storage, clock: fixedClock('2026-05-01T00:15:00Z') },
      filter,
    );
    expect(atExpiry.ok && atExpiry.value.length).toBeGreaterThan(0);
  });

  it('applies Time_Off, Holiday and inclusive lead time (Req 5.3, 5.4, 6.3, 6.5)', async () => {
    const off = config({
      staff: config().staff.map((s) =>
        s.id === 'ana'
          ? { ...s, timeOff: [{ startDate: '2026-06-01', endDate: '2026-06-01' }] }
          : s,
      ),
    });
    const storage = await setup(off);
    const deps = { storage, clock: fixedClock(NOW) };
    const r = await getAvailability(deps, req());
    expect(r.ok && new Set(r.value.map((s) => s.staffMemberId))).toEqual(new Set(['bo']));

    const hol = await setup(config({ holidays: [{ date: '2026-06-01' }] }));
    const h = await getAvailability({ storage: hol, clock: fixedClock(NOW) }, req());
    expect(h.ok && h.value).toEqual([]);

    const lead = await setup(config({ minimumLeadTimeMinutes: 60 }));
    const l = await getAvailability(
      { storage: lead, clock: fixedClock('2026-06-01T06:15:00Z') },
      req({ staffMemberId: 'ana' }),
    );
    expect(l.ok && l.value[0]?.start).toBe('2026-06-01T07:15:00Z'); // 06:15 + 60 = 07:15 inclusive
  });

  it('chains a sequence with the previous buffer and offers the single-staff option (Req 4.1, 4.4, 4.5)', async () => {
    const storage = await setup();
    const r = await getAvailability(
      { storage, clock: fixedClock(NOW) },
      req({ serviceSequence: ['cut', 'dye'] }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const first = r.value.filter((s) => s.start === '2026-06-01T07:00:00Z');
    // first-fit is ana+ana, which is also the only single-staff option (dye is ana only): deduped.
    expect(first).toHaveLength(1);
    expect(first[0]?.blocks.map((b) => [b.start, b.end])).toEqual([
      ['2026-06-01T07:00:00Z', '2026-06-01T07:45:00Z'],
      ['2026-06-01T07:45:00Z', '2026-06-01T08:45:00Z'],
    ]);
    expect(first[0]?.end).toBe('2026-06-01T08:45:00Z');
  });

  it('returns an error and no slots when a bound is a nonexistent local time (Req 20.5)', async () => {
    // Asia/Beirut and similar zones skip midnight; use a zone cfg with a gap at 00:00.
    const storage = await setup(config({ businessTimeZone: 'America/Havana' }));
    // Havana springs forward 2026-03-08 at 00:00 -> 01:00.
    const r = await getAvailability(
      { storage, clock: fixedClock('2026-01-01T00:00:00Z') },
      req({ startDate: '2026-03-08', endDate: '2026-03-08' }),
    );
    expect(!r.ok && r.error.code).toBe('LOCAL_TIME_NONEXISTENT');
  });

  it('does not call storage mutations (Req 2.8)', async () => {
    const storage = await setup();
    const calls: string[] = [];
    const proxy = new Proxy(storage, {
      get(target, prop, receiver) {
        calls.push(String(prop));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const bound = {
      getConfig: () => proxy.getConfig(),
      listActiveBlocks: proxy.listActiveBlocks.bind(storage),
      getHold: proxy.getHold.bind(storage),
    };
    await getAvailability({ storage: bound, clock: fixedClock(NOW) }, req());
    expect(calls.filter((c) => /^(claim|release|put|increment)/.test(c))).toEqual([]);
  });
});

// Feature: booking-engine-core, Property 1: No overlap per resource
// **Validates: Requirements 2.3, 2.4, 3.2, 3.3, 7.5, 7.9, 10.4, 13.1, 13.2, 13.6**
describe('Feature: booking-engine-core, Property 1: No overlap per resource', () => {
  const BASE = Date.parse('2026-06-01T07:00:00Z') / 1000; // 09:00 Madrid, start of Working_Hours
  const at = (minutes: number): Instant =>
    new Date((BASE + minutes * 60) * 1000).toISOString().replace('.000Z', 'Z') as Instant;
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    a.start < b.end && b.start < a.end;

  // Non-overlapping existing blocks by construction; gap 0 yields contiguous (touching) blocks.
  const existingArb = fc
    .array(
      fc.record({ gap: fc.integer({ min: 0, max: 20 }), len: fc.integer({ min: 1, max: 30 }) }),
      {
        maxLength: 20,
      },
    )
    .map((parts) => {
      const out: { start: number; end: number }[] = [];
      let cursor = 0;
      for (const p of parts) {
        const start = cursor + p.gap;
        const end = start + p.len;
        if (end > 120) break;
        out.push({ start, end });
        cursor = end;
      }
      return out;
    });

  const candidateArb = (existing: { start: number; end: number }[]) => {
    const free = fc
      .tuple(fc.integer({ min: -10, max: 125 }), fc.integer({ min: 1, max: 60 }))
      .map(([start, len]) => ({ start, end: start + len }));
    if (existing.length === 0) return free;
    const touching = fc
      .tuple(fc.constantFrom(...existing), fc.boolean(), fc.integer({ min: 1, max: 60 }))
      .map(([b, after, len]) =>
        after ? { start: b.end, end: b.end + len } : { start: b.start - len, end: b.start },
      );
    return fc.oneof(free, touching);
  };

  it('claim succeeds iff the candidate does not overlap; stored blocks never overlap; availability never offers overlapping slots', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('ana', 'bo'),
        existingArb.chain((existing) => fc.tuple(fc.constant(existing), candidateArb(existing))),
        async (staff, [existing, candidate]) => {
          const storage = await setup();
          const sid = staff as never;
          for (const [i, b] of existing.entries()) {
            const r = await storage.claim([
              {
                staffMemberId: sid,
                start: at(b.start),
                end: at(b.end),
                holdOrBookingId: `e${i}` as never,
              },
            ]);
            expect(r.ok).toBe(true);
          }

          // Availability (read path): no offered block of this staff overlaps an active block.
          const av = await getAvailability(
            { storage, clock: fixedClock(NOW), slotGranularityMinutes: 5 },
            req({ staffMemberId: staff }),
          );
          expect(av.ok).toBe(true);
          if (av.ok) {
            for (const slot of av.value) {
              for (const blk of slot.blocks) {
                const o = {
                  start: Date.parse(blk.start) / 1000 / 60 - BASE / 60,
                  end: Date.parse(blk.end) / 1000 / 60 - BASE / 60,
                };
                expect(existing.some((e) => overlaps(o, e))).toBe(false);
              }
            }
          }

          // Write path: claim succeeds iff no strict overlap.
          const expected = !existing.some((e) => overlaps(candidate, e));
          const res = await storage.claim([
            {
              staffMemberId: sid,
              start: at(candidate.start),
              end: at(candidate.end),
              holdOrBookingId: 'cand' as never,
            },
          ]);
          expect(res.ok).toBe(expected);

          // Stored blocks never overlap (touching allowed), whether the claim won or lost.
          const stored = (
            await storage.listActiveBlocks(sid, { start: at(-1000), end: at(1000) })
          ).map((b) => ({ start: Date.parse(b.start) / 60000, end: Date.parse(b.end) / 60000 }));
          for (let i = 0; i < stored.length; i++) {
            for (let j = i + 1; j < stored.length; j++) {
              expect(overlaps(stored[i] as never, stored[j] as never)).toBe(false);
            }
          }
          expect(stored).toHaveLength(existing.length + (expected ? 1 : 0));
        },
      ),
      { numRuns: 100 },
    );
  });
});

// Feature: booking-engine-core, Property 4: Slot duration across clock changes
// **Validates: Requirements 3.1, 15.8**
describe('Feature: booking-engine-core, Property 4: Slot duration across clock changes', () => {
  it('slot end - start equals Duration * 60 real seconds and block length equals Duration + Buffer on DST dates', async () => {
    await fc.assert(
      fc.asyncProperty(
        transitionArb,
        fc.integer({ min: 1, max: 600 }),
        fc.integer({ min: 0, max: 120 }),
        async (tr, duration, buffer) => {
          const zoned = toZoned(tr.instant, tr.zone);
          expect(zoned.ok).toBe(true);
          if (!zoned.ok) return;
          const date = zoned.value.date;
          const hours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
            dayOfWeek: d,
            startLocalTime: '00:30',
            endLocalTime: '23:30',
          }));
          const storage = await setup(
            config({
              businessTimeZone: tr.zone,
              services: [
                {
                  id: 'svc',
                  durationMinutes: duration,
                  bufferMinutes: buffer,
                  eligibleStaff: ['ana'],
                },
              ],
              staff: [{ id: 'ana', capacity: 1, workingHours: hours, timeOff: [] }],
            }),
          );
          const r = await getAvailability(
            { storage, clock: fixedClock('2020-01-01T00:00:00Z'), slotGranularityMinutes: 20 },
            { serviceSequence: ['svc'], startDate: date, endDate: date },
          );
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.value.length).toBeGreaterThan(0);
          for (const slot of r.value) {
            const elapsed = (Date.parse(slot.end) - Date.parse(slot.start)) / 1000;
            expect(elapsed).toBe(duration * 60);
            const blk = slot.blocks[0];
            expect((Date.parse(blk?.end ?? '') - Date.parse(blk?.start ?? '')) / 1000).toBe(
              (duration + buffer) * 60,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
