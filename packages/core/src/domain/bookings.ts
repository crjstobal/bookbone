// Direct booking, cancellation, and rescheduling of confirmed Bookings
// (Req 4.7-4.9, 9.1, 9.3, 9.5, 11.1, 11.3-11.8, 11.12, 12.1-12.10, 15.10, 17.1, 18.4, 18.5, 18.7, 20.7).
// Clock reads, slot validation, claims, and idempotency reuse the hold lifecycle helpers.
import { type BookingError, type Result, err, ok } from '../errors.js';
import type { BlockRef } from '../ports/storage.js';
import { epochSeconds, formatIso } from '../time/index.js';
import type {
  AppointmentBlock,
  Booking,
  BookingId,
  Customer,
  EngineConfig,
  Instant,
  StaffMemberId,
} from '../types.js';
import {
  type HoldDeps,
  Unstored,
  claimWithReaping,
  fail,
  newId,
  planSlot,
  readClock,
  resolveStart,
  runOp,
} from './holds.js';
import {
  generateManagementToken,
  hashSecret,
  maskEmail,
  verifyOwnerCredential,
  verifySecret,
} from './secrets.js';
import {
  validateBookDirectRequest,
  validateCancelRequest,
  validateRescheduleRequest,
} from './validation.js';

/** Log entry for non-fatal failures. Never carries secrets, the full email, or the full name. */
export interface BookingLogEntry {
  readonly event: 'notice_failed';
  readonly notice: 'booking_confirmed' | 'booking_cancelled' | 'booking_rescheduled';
  readonly bookingId: string;
  /** Masked with `maskEmail`. */
  readonly email: string;
}

export interface BookingDeps extends Omit<HoldDeps, 'log'> {
  readonly log?: (entry: BookingLogEntry) => void;
}

export interface BookDirectResult {
  readonly bookingId: BookingId;
  readonly status: 'confirmed';
  /** Present only in the response that issues it. */
  readonly managementToken?: string;
  /** True on an idempotent replay of a response that issued the token. */
  readonly managementTokenAlreadyIssued?: true;
}

export interface CancelBookingResult {
  readonly bookingId: BookingId;
  readonly status: 'cancelled';
}

export interface RescheduleResult {
  readonly bookingId: BookingId;
  readonly status: 'confirmed';
  readonly start: Instant;
  readonly staffAssignments: readonly StaffMemberId[];
  readonly blocks: readonly AppointmentBlock[];
}

const unauthorized = (): Unstored =>
  new Unstored({ code: 'UNAUTHORIZED', message: 'The credential is not valid.' });

const noConfig = () =>
  fail('VALIDATION_ERROR', 'No configuration is loaded.', { reason: 'CONFIG_NOT_LOADED' });

function bookingProblem(booking: Booking | undefined, id: string): BookingError {
  if (booking === undefined) {
    return {
      code: 'VALIDATION_ERROR',
      message: 'The Booking does not exist.',
      details: { reason: 'BOOKING_NOT_FOUND', bookingId: id },
    };
  }
  return {
    code: 'VALIDATION_ERROR',
    message: `The Booking is not confirmed (current: ${booking.status}).`,
    details: { reason: 'BOOKING_NOT_CONFIRMED', bookingId: id, status: booking.status },
  };
}

interface Presented {
  readonly managementToken?: string;
  readonly confirmationCode?: string;
  readonly ownerCredential?: string;
}

/** Digest input for the idempotency payload: never the raw secrets. */
function fingerprint(deps: BookingDeps, c: Presented): Record<string, unknown> {
  return {
    token: c.managementToken === undefined ? null : hashSecret(c.managementToken),
    code: c.confirmationCode === undefined ? null : hashSecret(c.confirmationCode),
    owner:
      c.ownerCredential === undefined
        ? null
        : verifyOwnerCredential(c.ownerCredential, deps.ownerCredential),
  };
}

const DUMMY_HASH = hashSecret('bookbone:dummy-management-token');

/**
 * Runs before the existence and status checks. Without a valid Owner_Credential, an unknown id
 * and a Booking that is not `confirmed` both answer UNAUTHORIZED, so the caller learns neither
 * that the id exists nor its status (Req 11.8, 12.9, security.md).
 */
function gateUnauthenticated(deps: BookingDeps, booking: Booking | undefined, c: Presented): void {
  if (
    c.ownerCredential !== undefined &&
    verifyOwnerCredential(c.ownerCredential, deps.ownerCredential)
  ) {
    return;
  }
  if (booking?.status !== 'confirmed') {
    verifySecret(c.managementToken ?? '', DUMMY_HASH);
    throw unauthorized();
  }
}

/**
 * Accepts a valid Owner_Credential, or the Management_Token of this Booking provided no
 * Confirmation_Code is presented (Req 11.8, 12.8, 12.9). Never reveals the Booking_Status.
 */
function authorizeBooking(deps: BookingDeps, booking: Booking, c: Presented): void {
  if (
    c.ownerCredential !== undefined &&
    verifyOwnerCredential(c.ownerCredential, deps.ownerCredential)
  ) {
    return;
  }
  if (
    c.confirmationCode === undefined &&
    c.managementToken !== undefined &&
    verifySecret(c.managementToken, booking.managementTokenHash)
  ) {
    return;
  }
  throw unauthorized();
}

function bookingStartSec(booking: Booking): number {
  return Math.min(...booking.blocks.map((b) => epochSeconds(b.start)));
}

/** Rejects when now is later than start minus the deadline; equality is accepted (Req 11.6, 11.7, 12.10). */
function checkDeadline(
  config: EngineConfig,
  booking: Booking,
  nowSec: number,
  action: 'cancel' | 'reschedule',
): Result<true> {
  if (config.cancellationDeadlineMinutes === undefined) return ok(true);
  const limit = bookingStartSec(booking) - config.cancellationDeadlineMinutes * 60;
  if (nowSec > limit) {
    return fail('DEADLINE_PASSED', `The deadline to ${action} this Booking has passed.`, {
      bookingId: booking.id,
      limit: formatIso(limit),
    });
  }
  return ok(true);
}

/** One notice, no secrets. A failure is logged with a masked email and never reverts (Req 18.5, 18.7). */
async function sendNotice(
  deps: BookingDeps,
  notice: BookingLogEntry['notice'],
  bookingId: BookingId,
  customer: Customer,
  subject: string,
  body: string,
): Promise<void> {
  let delivered: boolean;
  try {
    delivered = (await deps.email.send({ to: customer.email, subject, body })).delivered;
  } catch {
    delivered = false;
  }
  if (!delivered) {
    deps.log?.({
      event: 'notice_failed',
      notice,
      bookingId,
      email: maskEmail(customer.email),
    });
  }
}

const refsOf = (booking: { id: string; blocks: readonly AppointmentBlock[] }): BlockRef[] =>
  booking.blocks.map((b) => ({ ...b, holdOrBookingId: booking.id as BookingId }));

// ---------------------------------------------------------------------------
// bookDirect
// ---------------------------------------------------------------------------

export async function bookDirect(
  deps: BookingDeps,
  input: unknown,
): Promise<Result<BookDirectResult>> {
  const req = validateBookDirectRequest(input);
  if (!req.ok) return req;
  // Authorization before any effect (Req 9.3, 9.4).
  if (
    req.value.ownerCredential === undefined ||
    !verifyOwnerCredential(req.value.ownerCredential, deps.ownerCredential)
  ) {
    return err({ code: 'UNAUTHORIZED', message: 'The credential is not valid.' });
  }

  const config = await deps.storage.getConfig();
  if (!config) return noConfig();
  const start = resolveStart(req.value.start, config.businessTimeZone);
  if (!start.ok) return start;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);

  const outcome = await runOp<BookDirectResult>(
    deps,
    req.value.idempotencyKey,
    {
      op: 'bookDirect',
      serviceSequence: req.value.serviceSequence,
      start: start.value,
      staffAssignments: req.value.staffAssignments,
      customer: req.value.customer,
    },
    now,
    async () => {
      const plan = planSlot(
        config,
        req.value.serviceSequence,
        req.value.staffAssignments,
        start.value,
        nowSec,
      );
      if (!plan.ok) return plan;

      const bookingId = newId() as BookingId;
      const claim = await claimWithReaping(
        deps.storage,
        plan.value.map((b) => ({
          staffMemberId: b.staffMemberId,
          start: b.start,
          end: b.end,
          holdOrBookingId: bookingId,
        })),
        nowSec,
      );
      if (!claim.ok) {
        return fail('SLOT_UNAVAILABLE', 'The slot is no longer available.', {
          staffMemberId: claim.conflictingBlock.staffMemberId,
          start: claim.conflictingBlock.start,
          end: claim.conflictingBlock.end,
        });
      }

      const token = generateManagementToken();
      const blocks: AppointmentBlock[] = plan.value.map((b) => ({
        staffMemberId: b.staffMemberId,
        start: b.start,
        end: b.end,
      }));
      const booking: Booking = {
        id: bookingId,
        serviceSequence: req.value.serviceSequence,
        blocks,
        customer: req.value.customer,
        status: 'confirmed',
        managementTokenHash: hashSecret(token),
      };
      try {
        await deps.storage.putBooking(booking);
      } catch (e) {
        await deps.storage.release(refsOf(booking));
        throw e;
      }
      await sendNotice(
        deps,
        'booking_confirmed',
        bookingId,
        booking.customer,
        'Your appointment is confirmed',
        `Your appointment ${bookingId} is confirmed for ${start.value}.`,
      );
      return ok({ bookingId, status: 'confirmed' as const, managementToken: token });
    },
  );

  if (!outcome.result.ok) return outcome.result;
  return outcome.replayed && outcome.managementTokenAlreadyIssued
    ? ok({ ...outcome.result.value, managementTokenAlreadyIssued: true as const })
    : outcome.result;
}

// ---------------------------------------------------------------------------
// cancelBooking
// ---------------------------------------------------------------------------

export async function cancelBooking(
  deps: BookingDeps,
  input: unknown,
): Promise<Result<CancelBookingResult>> {
  const req = validateCancelRequest(input);
  if (!req.ok) return req;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);
  const bookingId = req.value.id as BookingId;

  const outcome = await runOp<CancelBookingResult>(
    deps,
    req.value.idempotencyKey,
    { op: 'cancelBooking', bookingId, ...fingerprint(deps, req.value) },
    now,
    async () => {
      const config = await deps.storage.getConfig();
      if (!config) return noConfig();

      const booking = await deps.storage.getBooking(bookingId);
      gateUnauthenticated(deps, booking, req.value);
      if (booking?.status !== 'confirmed') return err(bookingProblem(booking, bookingId));
      authorizeBooking(deps, booking, req.value);

      const deadline = checkDeadline(config, booking, nowSec, 'cancel');
      if (!deadline.ok) return deadline;

      // Invalidate the token with the status change (Req 11.12), then free the blocks.
      await deps.storage.putBooking({ ...booking, status: 'cancelled', managementTokenHash: '' });
      await deps.storage.release(refsOf(booking));
      await sendNotice(
        deps,
        'booking_cancelled',
        bookingId,
        booking.customer,
        'Your appointment was cancelled',
        `Your appointment ${bookingId} was cancelled.`,
      );
      return ok({ bookingId, status: 'cancelled' as const });
    },
  );
  return outcome.result;
}

// ---------------------------------------------------------------------------
// reschedule
// ---------------------------------------------------------------------------

export async function reschedule(
  deps: BookingDeps,
  input: unknown,
): Promise<Result<RescheduleResult>> {
  const req = validateRescheduleRequest(input);
  if (!req.ok) return req;

  const config = await deps.storage.getConfig();
  if (!config) return noConfig();
  // Local-time rules apply before any effect, including idempotency storage (Req 20.7).
  const newStart = resolveStart(req.value.newStart, config.businessTimeZone);
  if (!newStart.ok) return newStart;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);
  const bookingId = req.value.bookingId as BookingId;

  const outcome = await runOp<RescheduleResult>(
    deps,
    req.value.idempotencyKey,
    {
      op: 'reschedule',
      bookingId,
      newStart: newStart.value,
      staffAssignments: req.value.staffAssignments ?? null,
      ...fingerprint(deps, req.value),
    },
    now,
    async () => {
      const booking = await deps.storage.getBooking(bookingId);
      gateUnauthenticated(deps, booking, req.value);
      if (booking?.status !== 'confirmed') return err(bookingProblem(booking, bookingId));
      authorizeBooking(deps, booking, req.value);

      const deadline = checkDeadline(config, booking, nowSec, 'reschedule');
      if (!deadline.ok) return deadline;

      const assignments = req.value.staffAssignments ?? booking.blocks.map((b) => b.staffMemberId);
      if (assignments.length !== booking.serviceSequence.length) {
        return fail('VALIDATION_ERROR', 'One staff member per service is required.', {
          field: 'staffAssignments',
          reason: 'LENGTH_MISMATCH',
        });
      }
      const plan = planSlot(config, booking.serviceSequence, assignments, newStart.value, nowSec);
      if (!plan.ok) return plan;

      const newBlocks: AppointmentBlock[] = plan.value.map((b) => ({
        staffMemberId: b.staffMemberId,
        start: b.start,
        end: b.end,
      }));
      const newClaims = newBlocks.map((b) => ({ ...b, holdOrBookingId: bookingId }));
      const oldRefs = refsOf(booking);

      // Claim the new blocks first; the old ones stay in place until the new ones are secured.
      let claim = await claimWithReaping(deps.storage, newClaims, nowSec);
      let oldReleased = false;
      if (!claim.ok) {
        const failed = claim.conflictingBlock;
        const blockers = await deps.storage.listActiveBlocks(failed.staffMemberId, {
          start: failed.start,
          end: failed.end,
        });
        if (blockers.some((b) => b.holdOrBookingId === bookingId)) {
          // The new block overlaps this Booking's own old block (Req 12.6): swap in two steps,
          // restoring the old claims if the new ones still cannot be taken.
          await deps.storage.release(oldRefs);
          oldReleased = true;
          claim = await claimWithReaping(deps.storage, newClaims, nowSec);
          if (!claim.ok) {
            await deps.storage.claim(oldRefs);
          }
        }
      }
      if (!claim.ok) {
        return fail('SLOT_UNAVAILABLE', 'The slot is not available.', {
          staffMemberId: claim.conflictingBlock.staffMemberId,
          start: claim.conflictingBlock.start,
          end: claim.conflictingBlock.end,
        });
      }

      // Same id, status, and token hash; only the blocks change (Req 12.3).
      await deps.storage.putBooking({ ...booking, blocks: newBlocks });
      if (!oldReleased) await deps.storage.release(oldRefs);
      await sendNotice(
        deps,
        'booking_rescheduled',
        bookingId,
        booking.customer,
        'Your appointment was rescheduled',
        `Your appointment ${bookingId} was rescheduled to ${newStart.value}.`,
      );
      return ok({
        bookingId,
        status: 'confirmed' as const,
        start: newStart.value,
        staffAssignments: plan.value.map((b) => b.staffMemberId),
        blocks: newBlocks,
      });
    },
  );
  return outcome.result;
}
