import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { type Result, ok } from '../errors.js';
import type { ClockPort } from '../ports/clock.js';
import { epochSecondsArb, instantArb, isoFromEpoch } from '../test/arbitraries/index.js';
import type { EngineConfig, IanaZone, IdempotencyKey, Instant } from '../types.js';
import { runIdempotent } from './idempotency.js';

interface FakeClock extends ClockPort {
  set(instant: Instant): void;
}

function fakeClock(initial: Instant): FakeClock {
  let current = initial;
  return {
    now: () => Promise.resolve(current),
    set: (i) => {
      current = i;
    },
  };
}

function config(retentionMinutes: number): EngineConfig {
  return {
    businessTimeZone: 'UTC' as IanaZone,
    services: [],
    staff: [],
    holidays: [],
    minimumLeadTimeMinutes: 0,
    holdDurationMinutes: 10,
    maxConfirmationAttempts: 5,
    idempotencyKeyRetentionMinutes: retentionMinutes,
  };
}

interface Created {
  bookingId: string;
  managementToken: string;
}

/** A mutation that "creates a booking" and counts how many times it ran. */
function makeMutation(): { execute: () => Promise<Result<Created>>; bookings: () => number } {
  let n = 0;
  return {
    execute: async () => {
      await Promise.resolve();
      n += 1;
      return ok({ bookingId: `booking-${n}`, managementToken: `token-${n}` });
    },
    bookings: () => n,
  };
}

const keyArb = fc.string({ minLength: 1, maxLength: 40 }).map((s) => s as IdempotencyKey);
const retriesArb = fc.integer({ min: 2, max: 100 });
const payloadArb = fc.record({ start: instantArb, note: fc.string({ maxLength: 20 }) });
const opts = { numRuns: 100 };

function setup(start: Instant, retentionMinutes = 60) {
  const clock = fakeClock(start);
  const storage = new MemoryStorageAdapter({ clock });
  return { clock, storage, ready: storage.putConfig(config(retentionMinutes)) };
}

describe('Feature: booking-engine-core, Property 6: N retries with the same idempotency key yield one booking', () => {
  it('**Validates: Requirements 7.11, 7.12, 9.7, 14.2, 14.3, 14.4, 14.11** sequential retries execute once and replay without the token', async () => {
    await fc.assert(
      fc.asyncProperty(keyArb, payloadArb, retriesArb, instantArb, async (key, payload, n, t0) => {
        const { storage, clock, ready } = setup(t0);
        await ready;
        const m = makeMutation();
        const first = await runIdempotent({ storage, clock, key, payload, execute: m.execute });
        expect(first.replayed).toBe(false);
        expect(first.managementTokenAlreadyIssued).toBe(true);
        expect(first.result.ok && first.result.value.managementToken).toBe('token-1');
        for (let i = 1; i < n; i++) {
          const r = await runIdempotent({ storage, clock, key, payload, execute: m.execute });
          expect(r.replayed).toBe(true);
          expect(r.managementTokenAlreadyIssued).toBe(true);
          expect(JSON.stringify(r.result)).not.toContain('token-');
          expect(r.result.ok && r.result.value).toMatchObject({ bookingId: 'booking-1' });
        }
        expect(m.bookings()).toBe(1);
      }),
      opts,
    );
  });

  it('**Validates: Requirements 8.15, 11.11, 12.11, 14.5, 16.5, 16.6** concurrent Promise.all retries execute once', async () => {
    await fc.assert(
      fc.asyncProperty(keyArb, payloadArb, retriesArb, instantArb, async (key, payload, n, t0) => {
        const { storage, clock, ready } = setup(t0);
        await ready;
        const m = makeMutation();
        const outcomes = await Promise.all(
          Array.from({ length: n }, () =>
            runIdempotent({ storage, clock, key, payload, execute: m.execute }),
          ),
        );
        expect(m.bookings()).toBe(1);
        expect(outcomes.filter((o) => !o.replayed)).toHaveLength(1);
        for (const o of outcomes) {
          expect(o.result.ok && o.result.value).toMatchObject({ bookingId: 'booking-1' });
          expect(o.managementTokenAlreadyIssued).toBe(true);
        }
      }),
      opts,
    );
  });

  it('**Validates: Requirements 14.6, 14.7** same key with a different payload conflicts and does not execute', async () => {
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        payloadArb,
        payloadArb,
        retriesArb,
        fc.boolean(),
        instantArb,
        async (key, p1, p2, n, concurrent, t0) => {
          fc.pre(JSON.stringify(p1) !== JSON.stringify(p2));
          const { storage, clock, ready } = setup(t0);
          await ready;
          const m = makeMutation();
          await runIdempotent({ storage, clock, key, payload: p1, execute: m.execute });
          const call = () =>
            runIdempotent({ storage, clock, key, payload: p2, execute: m.execute });
          const outcomes = concurrent
            ? await Promise.all(Array.from({ length: n }, call))
            : await (async () => {
                const acc = [];
                for (let i = 0; i < n; i++) acc.push(await call());
                return acc;
              })();
          for (const o of outcomes) {
            expect(!o.result.ok && o.result.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
          }
          expect(m.bookings()).toBe(1);
          // The original payload still replays the stored result.
          const again = await runIdempotent({
            storage,
            clock,
            key,
            payload: p1,
            execute: m.execute,
          });
          expect(again.replayed).toBe(true);
          expect(m.bookings()).toBe(1);
        },
      ),
      opts,
    );
  });

  it('**Validates: Requirements 14.8** retries replay before retention elapses and re-execute after it', async () => {
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        payloadArb,
        epochSecondsArb,
        fc.integer({ min: 1, max: 10_000 }),
        retriesArb,
        async (key, payload, t0s, retention, n) => {
          const t0 = isoFromEpoch(t0s);
          const { storage, clock, ready } = setup(t0, retention);
          await ready;
          const m = makeMutation();
          await runIdempotent({ storage, clock, key, payload, execute: m.execute });
          // One second before expiry: still a replay.
          clock.set(isoFromEpoch(t0s + retention * 60 - 1));
          for (let i = 0; i < n; i++) {
            const r = await runIdempotent({ storage, clock, key, payload, execute: m.execute });
            expect(r.replayed).toBe(true);
          }
          expect(m.bookings()).toBe(1);
          // At expiry: the key is treated as unseen and executes once more.
          clock.set(isoFromEpoch(t0s + retention * 60));
          const after = await Promise.all(
            Array.from({ length: n }, () =>
              runIdempotent({ storage, clock, key, payload, execute: m.execute }),
            ),
          );
          expect(m.bookings()).toBe(2);
          expect(after.filter((o) => !o.replayed)).toHaveLength(1);
        },
      ),
      opts,
    );
  });
});
