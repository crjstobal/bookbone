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

export interface AppointmentBlockClaim {
  readonly staffMemberId: StaffMemberId;
  readonly start: Instant;
  /** Exclusive. */
  readonly end: Instant;
  readonly holdOrBookingId: HoldId | BookingId;
}

/** Identifies a previously claimed block for release. */
export interface BlockRef {
  readonly staffMemberId: StaffMemberId;
  readonly start: Instant;
  readonly end: Instant;
  readonly holdOrBookingId: HoldId | BookingId;
}

export type ClaimResult =
  { readonly ok: true } | { readonly ok: false; readonly conflictingBlock: AppointmentBlockClaim };

/**
 * Persistence port. Reads of unknown ids or keys resolve to `undefined`
 * (never throw, never return null).
 */
export interface StoragePort {
  /**
   * All-or-nothing: registers every block or none. When any block overlaps an
   * existing claim, nothing is registered and the result names the first
   * failing block as `conflictingBlock`.
   */
  claim(blocks: readonly AppointmentBlockClaim[]): Promise<ClaimResult>;

  /** Releasing an already-free block is a no-op, never an error. */
  release(blockRefs: readonly BlockRef[]): Promise<void>;

  /** Resolves `undefined` for an unknown id. */
  getHold(id: HoldId): Promise<Hold | undefined>;
  putHold(hold: Hold): Promise<void>;

  /** Resolves `undefined` for an unknown id. */
  getBooking(id: BookingId): Promise<Booking | undefined>;
  putBooking(booking: Booking): Promise<void>;

  /**
   * Active blocks only (confirmed bookings and non-expired holds) overlapping
   * the window, for overlap checks. The port runs no timers.
   */
  listActiveBlocks(
    staffMemberId: StaffMemberId,
    window: { start: Instant; end: Instant },
  ): Promise<AppointmentBlockClaim[]>;

  /** Resolves `undefined` when no configuration is stored. */
  getConfig(): Promise<EngineConfig | undefined>;
  /** Atomic swap. The caller validates before calling. */
  putConfig(config: EngineConfig): Promise<void>;

  /**
   * Atomic store-if-absent. Returns the stored record, which is the
   * pre-existing one when the key was already present.
   */
  putIdempotencyRecordIfAbsent(record: IdempotencyRecord): Promise<IdempotencyRecord>;
  /** Resolves `undefined` for an unknown key. */
  getIdempotencyRecord(key: IdempotencyKey): Promise<IdempotencyRecord | undefined>;

  /** Atomic +1. Returns the new count. */
  incrementFailedAttempts(holdId: HoldId): Promise<number>;
}
