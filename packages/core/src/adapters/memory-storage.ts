import type { ClockPort } from '../ports/clock.js';
import type {
  AppointmentBlockClaim,
  BlockRef,
  ClaimResult,
  StoragePort,
} from '../ports/storage.js';
import { addSeconds, epochSeconds } from '../time/index.js';
import type {
  Booking,
  BookingId,
  EngineConfig,
  Hold,
  HoldId,
  IdempotencyKey,
  IdempotencyRecord,
  Instant,
  StaffMemberId,
} from '../types.js';

export interface MemoryStorageOptions {
  /**
   * Source of "now" used only to expire idempotency records. Retention comes
   * from the stored configuration (`idempotencyKeyRetentionMinutes`). Without
   * a clock or a stored configuration, records never expire.
   */
  readonly clock?: ClockPort;
}

/** True when two half-open intervals [start, end) overlap (strict rule). */
function overlaps(
  a: { readonly start: Instant; readonly end: Instant },
  b: { readonly start: Instant; readonly end: Instant },
): boolean {
  return epochSeconds(a.start) < epochSeconds(b.end) && epochSeconds(b.start) < epochSeconds(a.end);
}

function sameBlock(a: BlockRef, b: AppointmentBlockClaim): boolean {
  return (
    a.staffMemberId === b.staffMemberId &&
    a.holdOrBookingId === b.holdOrBookingId &&
    epochSeconds(a.start) === epochSeconds(b.start) &&
    epochSeconds(a.end) === epochSeconds(b.end)
  );
}

/**
 * In-memory `StoragePort`. No network, no environment variables. Every
 * mutation runs synchronously between awaits, so concurrent callers cannot
 * interleave inside a check-then-write sequence.
 *
 * Stores only the hashes carried by `Hold` and `Booking`; it never sees the
 * plaintext Confirmation_Code or Management_Token.
 */
export class MemoryStorageAdapter implements StoragePort {
  private readonly claims = new Map<StaffMemberId, AppointmentBlockClaim[]>();
  private readonly holds = new Map<HoldId, Hold>();
  private readonly bookings = new Map<BookingId, Booking>();
  private readonly idempotency = new Map<IdempotencyKey, IdempotencyRecord>();
  private readonly failedAttempts = new Map<HoldId, number>();
  private config: EngineConfig | undefined;
  private readonly clock: ClockPort | undefined;

  constructor(options: MemoryStorageOptions = {}) {
    this.clock = options.clock;
  }

  claim(blocks: readonly AppointmentBlockClaim[]): Promise<ClaimResult> {
    // Entirely synchronous: check all, then register all.
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i] as AppointmentBlockClaim;
      const existing = this.claims.get(block.staffMemberId) ?? [];
      const clash =
        existing.some((e) => overlaps(block, e)) ||
        blocks
          .slice(0, i)
          .some((p) => p.staffMemberId === block.staffMemberId && overlaps(block, p));
      if (clash) return Promise.resolve({ ok: false, conflictingBlock: { ...block } });
    }
    for (const block of blocks) {
      const list = this.claims.get(block.staffMemberId) ?? [];
      list.push({ ...block });
      this.claims.set(block.staffMemberId, list);
    }
    return Promise.resolve({ ok: true });
  }

  release(blockRefs: readonly BlockRef[]): Promise<void> {
    for (const ref of blockRefs) {
      const list = this.claims.get(ref.staffMemberId);
      if (!list) continue;
      const idx = list.findIndex((c) => sameBlock(ref, c));
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.claims.delete(ref.staffMemberId);
    }
    return Promise.resolve();
  }

  getHold(id: HoldId): Promise<Hold | undefined> {
    const hold = this.holds.get(id);
    return Promise.resolve(hold === undefined ? undefined : structuredClone(hold));
  }

  putHold(hold: Hold): Promise<void> {
    this.holds.set(hold.id, structuredClone(hold));
    return Promise.resolve();
  }

  getBooking(id: BookingId): Promise<Booking | undefined> {
    const booking = this.bookings.get(id);
    return Promise.resolve(booking === undefined ? undefined : structuredClone(booking));
  }

  putBooking(booking: Booking): Promise<void> {
    this.bookings.set(booking.id, structuredClone(booking));
    return Promise.resolve();
  }

  listActiveBlocks(
    staffMemberId: StaffMemberId,
    window: { start: Instant; end: Instant },
  ): Promise<AppointmentBlockClaim[]> {
    const list = this.claims.get(staffMemberId) ?? [];
    return Promise.resolve(list.filter((c) => overlaps(c, window)).map((c) => ({ ...c })));
  }

  getConfig(): Promise<EngineConfig | undefined> {
    return Promise.resolve(this.config === undefined ? undefined : structuredClone(this.config));
  }

  putConfig(config: EngineConfig): Promise<void> {
    this.config = structuredClone(config);
    return Promise.resolve();
  }

  async putIdempotencyRecordIfAbsent(record: IdempotencyRecord): Promise<IdempotencyRecord> {
    const now = await this.now();
    // Synchronous from here: read, decide, write.
    const existing = this.live(record.key, now);
    if (existing !== undefined) return structuredClone(existing);
    this.idempotency.set(record.key, structuredClone(record));
    return structuredClone(record);
  }

  async getIdempotencyRecord(key: IdempotencyKey): Promise<IdempotencyRecord | undefined> {
    const now = await this.now();
    const found = this.live(key, now);
    return found === undefined ? undefined : structuredClone(found);
  }

  incrementFailedAttempts(holdId: HoldId): Promise<number> {
    const next = (this.failedAttempts.get(holdId) ?? 0) + 1;
    this.failedAttempts.set(holdId, next);
    return Promise.resolve(next);
  }

  private async now(): Promise<Instant | undefined> {
    return this.clock === undefined ? undefined : this.clock.now();
  }

  /** Returns the record unless its retention period elapsed (then it is absent). */
  private live(key: IdempotencyKey, now: Instant | undefined): IdempotencyRecord | undefined {
    const record = this.idempotency.get(key);
    if (record === undefined) return undefined;
    const retention = this.config?.idempotencyKeyRetentionMinutes;
    if (now !== undefined && retention !== undefined) {
      const expiresAt = addSeconds(record.storedAt, retention * 60);
      if (epochSeconds(now) >= epochSeconds(expiresAt)) {
        this.idempotency.delete(key);
        return undefined;
      }
    }
    return record;
  }
}
