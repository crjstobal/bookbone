import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AppointmentBlockClaim } from '../ports/storage.js';
import { isoFromEpoch } from '../test/arbitraries/index.js';
import type { BookingId, HoldId, StaffMemberId } from '../types.js';
import { MemoryStorageAdapter } from './memory-storage.js';

const STAFF = 'staff-1' as StaffMemberId;
const BASE = 1_800_000_000;
const WIDE = { start: isoFromEpoch(0), end: isoFromEpoch(4_102_444_800) };

const block = (start: number, end: number, id: string): AppointmentBlockClaim => ({
  staffMemberId: STAFF,
  start: isoFromEpoch(start),
  end: isoFromEpoch(end),
  holdOrBookingId: id as HoldId,
});

const key = (b: AppointmentBlockClaim): string => `${b.start}|${b.end}|${b.holdOrBookingId}`;

describe('Feature: booking-engine-core, Property 2: A single winner with concurrent claims (atomic, all-or-nothing)', () => {
  it('**Validates: Requirements 4.7, 4.8, 4.9, 12.1, 12.2, 13.3, 13.4, 13.5, 16.2, 16.3, 16.10** exactly one of N mutually overlapping concurrent claims wins', async () => {
    // Every interval contains the point BASE, so all pairs overlap.
    const claimArb = fc
      .tuple(fc.integer({ min: 0, max: 3600 }), fc.integer({ min: 1, max: 3600 }))
      .map(([before, after]) => [BASE - before, BASE + after] as const);

    await fc.assert(
      fc.asyncProperty(fc.array(claimArb, { minLength: 2, maxLength: 10 }), async (intervals) => {
        const storage = new MemoryStorageAdapter();
        const claims = intervals.map(([s, e], i) => block(s, e, `h${i}`));
        const results = await Promise.all(claims.map((c) => storage.claim([c])));

        const winners = claims.filter((_, i) => results[i]?.ok === true);
        expect(winners).toHaveLength(1);
        for (const [i, r] of results.entries()) {
          if (!r.ok) expect(key(r.conflictingBlock)).toBe(key(claims[i] as AppointmentBlockClaim));
        }
        const active = await storage.listActiveBlocks(STAFF, WIDE);
        expect(active.map(key).sort()).toEqual(winners.map(key).sort());
      }),
      { numRuns: 100 },
    );
  });

  it('winners are exactly the registered blocks when some claims overlap and others are disjoint', async () => {
    // Each claim sits in its own slot group; claims in the same group overlap.
    const claimArb = fc.tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 600 }));
    await fc.assert(
      fc.asyncProperty(fc.array(claimArb, { minLength: 2, maxLength: 10 }), async (specs) => {
        const storage = new MemoryStorageAdapter();
        const claims = specs.map(([group, jitter], i) => {
          const centre = BASE + group * 100_000;
          return block(centre - jitter, centre + 1 + jitter, `h${i}`);
        });
        const results = await Promise.all(claims.map((c) => storage.claim([c])));
        const winners = claims.filter((_, i) => results[i]?.ok === true);
        const groups = new Set(specs.map(([g]) => g));
        expect(winners).toHaveLength(groups.size);
        const active = await storage.listActiveBlocks(STAFF, WIDE);
        expect(active.map(key).sort()).toEqual(winners.map(key).sort());
      }),
      { numRuns: 100 },
    );
  });

  it('a multi-block claim (1-100 blocks) with one forced collision fails and registers nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 100 }), fc.nat(), async (count, rawIndex) => {
        const storage = new MemoryStorageAdapter();
        const slot = 900;
        const blocks = Array.from({ length: count }, (_, i) =>
          block(BASE + i * slot, BASE + (i + 1) * slot, 'multi'),
        );
        const collideAt = rawIndex % count;
        const existing = {
          ...block(BASE + collideAt * slot + 100, BASE + collideAt * slot + 200, 'existing'),
          holdOrBookingId: 'existing' as BookingId,
        };
        expect((await storage.claim([existing])).ok).toBe(true);
        const before = await storage.listActiveBlocks(STAFF, WIDE);

        const result = await storage.claim(blocks);
        expect(result.ok).toBe(false);
        const after = await storage.listActiveBlocks(STAFF, WIDE);
        expect(after).toHaveLength(before.length);
        expect(after.map(key)).toEqual(before.map(key));
      }),
      { numRuns: 100 },
    );
  });
});
