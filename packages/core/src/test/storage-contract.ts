import { describe, expect, it } from 'vitest';
import type { ClockPort } from '../ports/clock.js';
import type { AppointmentBlockClaim, StoragePort } from '../ports/storage.js';
import { addSeconds, formatIso } from '../time/index.js';
import type {
  BookingId,
  EngineConfig,
  HoldId,
  IanaZone,
  IdempotencyKey,
  IdempotencyRecord,
  Instant,
  StaffMemberId,
} from '../types.js';

/** A clock the suite can move, so retention expiry is tested without sleeping. */
export interface MutableClock extends ClockPort {
  set(instant: Instant): void;
}

/**
 * Builds an adapter that reads "now" from the given clock. Needed only for the
 * retention-expiry tests. Adapters whose retention is enforced elsewhere (for
 * example by a store-side TTL) may omit it; those tests are then skipped.
 */
export type MakeAdapterWithClock = (clock: ClockPort) => StoragePort;

const T0 = 1_800_000_000; // whole seconds, arbitrary fixed origin
const at = (offsetSeconds: number): Instant => formatIso(T0 + offsetSeconds);

const staff = (id: string): StaffMemberId => id as StaffMemberId;
const holdId = (id: string): HoldId => id as HoldId;
const key = (id: string): IdempotencyKey => id as IdempotencyKey;

function block(
  staffId: string,
  startSec: number,
  endSec: number,
  owner = 'hold-1',
): AppointmentBlockClaim {
  return {
    staffMemberId: staff(staffId),
    start: at(startSec),
    end: at(endSec),
    holdOrBookingId: holdId(owner),
  };
}

function record(id: string, digest: string, storedAt: Instant): IdempotencyRecord {
  return {
    key: key(id),
    payloadDigest: digest,
    result: { digest },
    tokenAlreadyIssued: false,
    storedAt,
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

function makeClock(initial: Instant): MutableClock {
  let current = initial;
  return {
    now: () => Promise.resolve(current),
    set: (instant) => {
      current = instant;
    },
  };
}

/**
 * Shared behavioral contract for every `StoragePort` implementation
 * (Requirement 16.11). Each test gets a fresh adapter from `makeAdapter`.
 */
export function runStorageContractSuite(
  makeAdapter: () => StoragePort,
  makeAdapterWithClock?: MakeAdapterWithClock,
): void {
  const window = { start: at(-86_400), end: at(86_400) };

  describe('StoragePort contract', () => {
    describe('claim', () => {
      it('registers every block of a successful claim', async () => {
        const s = makeAdapter();
        const blocks = [block('a', 0, 600), block('b', 0, 600)];
        expect(await s.claim(blocks)).toEqual({ ok: true });
        expect(await s.listActiveBlocks(staff('a'), window)).toHaveLength(1);
        expect(await s.listActiveBlocks(staff('b'), window)).toHaveLength(1);
      });

      it('is all-or-nothing: a conflicting block leaves nothing registered', async () => {
        const s = makeAdapter();
        await s.claim([block('a', 0, 600, 'existing')]);

        const result = await s.claim([block('b', 0, 600, 'new'), block('a', 300, 900, 'new')]);

        expect(result.ok).toBe(false);
        expect(await s.listActiveBlocks(staff('b'), window)).toEqual([]);
        expect(await s.listActiveBlocks(staff('a'), window)).toHaveLength(1);
      });

      it('names the failing block in the conflict result', async () => {
        const s = makeAdapter();
        await s.claim([block('a', 0, 600, 'existing')]);
        const failing = block('a', 300, 900, 'new');

        const result = await s.claim([block('b', 0, 600, 'new'), failing]);

        expect(result).toEqual({ ok: false, conflictingBlock: failing });
      });

      it('reports the first failing block when several conflict', async () => {
        const s = makeAdapter();
        await s.claim([block('a', 0, 600, 'x'), block('b', 0, 600, 'y')]);
        const first = block('a', 100, 200, 'new');

        const result = await s.claim([first, block('b', 100, 200, 'new')]);

        expect(result).toEqual({ ok: false, conflictingBlock: first });
      });

      it('rejects a claim whose own blocks overlap for the same staff member', async () => {
        const s = makeAdapter();
        const result = await s.claim([block('a', 0, 600, 'new'), block('a', 300, 900, 'new')]);
        expect(result.ok).toBe(false);
        expect(await s.listActiveBlocks(staff('a'), window)).toEqual([]);
      });

      it('accepts contiguous blocks that share only a boundary', async () => {
        const s = makeAdapter();
        expect(await s.claim([block('a', 0, 600, 'first')])).toEqual({ ok: true });
        expect(await s.claim([block('a', 600, 1200, 'second')])).toEqual({ ok: true });
        expect(await s.claim([block('a', -600, 0, 'third')])).toEqual({ ok: true });
        expect(await s.listActiveBlocks(staff('a'), window)).toHaveLength(3);
      });

      it('accepts contiguous blocks inside a single claim', async () => {
        const s = makeAdapter();
        const result = await s.claim([block('a', 0, 600, 'h'), block('a', 600, 1200, 'h')]);
        expect(result).toEqual({ ok: true });
      });

      it('rejects a second claim for the same interval and staff member', async () => {
        const s = makeAdapter();
        await s.claim([block('a', 0, 600, 'one')]);
        expect((await s.claim([block('a', 0, 600, 'two')])).ok).toBe(false);
      });

      it('allows the same interval for different staff members', async () => {
        const s = makeAdapter();
        await s.claim([block('a', 0, 600, 'one')]);
        expect(await s.claim([block('b', 0, 600, 'two')])).toEqual({ ok: true });
      });

      it('lets exactly one of many concurrent overlapping claims win', async () => {
        const s = makeAdapter();
        const results = await Promise.all(
          Array.from({ length: 8 }, (_, i) => s.claim([block('a', 0, 600, `hold-${i}`)])),
        );
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(await s.listActiveBlocks(staff('a'), window)).toHaveLength(1);
      });
    });

    describe('release', () => {
      it('frees a claimed block so it can be claimed again', async () => {
        const s = makeAdapter();
        const b = block('a', 0, 600, 'one');
        await s.claim([b]);
        await s.release([b]);
        expect(await s.listActiveBlocks(staff('a'), window)).toEqual([]);
        expect(await s.claim([block('a', 0, 600, 'two')])).toEqual({ ok: true });
      });

      it('resolves without error when the block is already free', async () => {
        const s = makeAdapter();
        await expect(s.release([block('a', 0, 600)])).resolves.toBeUndefined();
        const b = block('a', 0, 600);
        await s.claim([b]);
        await s.release([b]);
        await expect(s.release([b])).resolves.toBeUndefined();
      });

      it('releases only the referenced block', async () => {
        const s = makeAdapter();
        const keep = block('a', 600, 1200, 'keep');
        const drop = block('a', 0, 600, 'drop');
        await s.claim([keep, drop]);
        await s.release([drop]);
        expect(await s.listActiveBlocks(staff('a'), window)).toEqual([keep]);
      });
    });

    describe('reads of unknown ids', () => {
      it('resolves undefined for an unknown hold, booking, idempotency key, and config', async () => {
        const s = makeAdapter();
        expect(await s.getHold(holdId('missing'))).toBeUndefined();
        expect(await s.getBooking('missing' as BookingId)).toBeUndefined();
        expect(await s.getIdempotencyRecord(key('missing'))).toBeUndefined();
        expect(await s.getConfig()).toBeUndefined();
      });

      it('returns an empty list for a staff member with no blocks', async () => {
        const s = makeAdapter();
        expect(await s.listActiveBlocks(staff('nobody'), window)).toEqual([]);
      });
    });

    describe('configuration', () => {
      it('returns the stored configuration and replaces it on a second put', async () => {
        const s = makeAdapter();
        await s.putConfig(config(60));
        expect(await s.getConfig()).toEqual(config(60));
        await s.putConfig(config(120));
        expect(await s.getConfig()).toEqual(config(120));
      });
    });

    describe('idempotency records', () => {
      it('stores a new record and returns it', async () => {
        const s = makeAdapter();
        const r = record('k1', 'd1', at(0));
        expect(await s.putIdempotencyRecordIfAbsent(r)).toEqual(r);
        expect(await s.getIdempotencyRecord(key('k1'))).toEqual(r);
      });

      it('keeps the original value when the key is already present', async () => {
        const s = makeAdapter();
        const original = record('k1', 'original', at(0));
        await s.putIdempotencyRecordIfAbsent(original);

        const returned = await s.putIdempotencyRecordIfAbsent(record('k1', 'other', at(5)));

        expect(returned).toEqual(original);
        expect(await s.getIdempotencyRecord(key('k1'))).toEqual(original);
      });

      it('lets exactly one of many concurrent writers store its record', async () => {
        const s = makeAdapter();
        const returned = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            s.putIdempotencyRecordIfAbsent(record('k1', `d${i}`, at(0))),
          ),
        );
        expect(new Set(returned.map((r) => r.payloadDigest)).size).toBe(1);
      });
    });

    describe('failed-attempt counting', () => {
      it('starts at 1 and increases by 1 per call, per hold', async () => {
        const s = makeAdapter();
        expect(await s.incrementFailedAttempts(holdId('h1'))).toBe(1);
        expect(await s.incrementFailedAttempts(holdId('h1'))).toBe(2);
        expect(await s.incrementFailedAttempts(holdId('h2'))).toBe(1);
      });

      it('counts concurrent increments without losing any', async () => {
        const s = makeAdapter();
        const counts = await Promise.all(
          Array.from({ length: 20 }, () => s.incrementFailedAttempts(holdId('h1'))),
        );
        expect([...counts].sort((a, b) => a - b)).toEqual(
          Array.from({ length: 20 }, (_, i) => i + 1),
        );
      });
    });

    describe.skipIf(makeAdapterWithClock === undefined)('idempotency retention', () => {
      const setup = async (retentionMinutes: number) => {
        const clock = makeClock(at(0));
        const s = (makeAdapterWithClock as MakeAdapterWithClock)(clock);
        await s.putConfig(config(retentionMinutes));
        return { clock, s };
      };

      it('still returns a record before its retention period elapses', async () => {
        const { clock, s } = await setup(10);
        const r = record('k1', 'd1', at(0));
        await s.putIdempotencyRecordIfAbsent(r);
        clock.set(addSeconds(at(0), 10 * 60 - 1));
        expect(await s.getIdempotencyRecord(key('k1'))).toEqual(r);
      });

      it('treats a record as absent once its retention period elapsed', async () => {
        const { clock, s } = await setup(10);
        await s.putIdempotencyRecordIfAbsent(record('k1', 'd1', at(0)));
        clock.set(addSeconds(at(0), 10 * 60));
        expect(await s.getIdempotencyRecord(key('k1'))).toBeUndefined();
      });

      it('accepts a new record for a key whose earlier record expired', async () => {
        const { clock, s } = await setup(10);
        await s.putIdempotencyRecordIfAbsent(record('k1', 'old', at(0)));
        clock.set(addSeconds(at(0), 11 * 60));
        const fresh = record('k1', 'new', at(11 * 60));
        expect(await s.putIdempotencyRecordIfAbsent(fresh)).toEqual(fresh);
        expect(await s.getIdempotencyRecord(key('k1'))).toEqual(fresh);
      });
    });
  });
}
