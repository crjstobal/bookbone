// Hold lifecycle: createHold, confirmHold, cancelHold
// (Req 4.7-4.9, 6.4, 6.6, 7, 8, 9.2, 9.6, 10, 11.2, 11.9, 11.10, 17.1, 17.6, 18.4, 18.7, 20.6).
// Holds expire lazily: expiry is evaluated against the clock instant taken at the start of
// each operation, never by a background process.
import { randomBytes } from 'node:crypto';
import { type BookingError, type Result, err, ok } from '../errors.js';
import type { ClockPort } from '../ports/clock.js';
import type { EmailPort } from '../ports/email.js';
import type { BlockRef, ClaimResult, StoragePort } from '../ports/storage.js';
import {
  addSeconds,
  dayOfWeek,
  epochSeconds,
  expandLocalWindow,
  formatIso,
  parseIso,
  toInstant,
  toZoned,
} from '../time/index.js';
import type {
  AppointmentBlock,
  Booking,
  BookingId,
  BookingStatus,
  Customer,
  EngineConfig,
  Hold,
  HoldId,
  Instant,
  Service,
  ServiceId,
  StaffMember,
  StaffMemberId,
} from '../types.js';
import { type IdempotentOutcome, runIdempotent } from './idempotency.js';
import {
  generateConfirmationCode,
  generateManagementToken,
  hashSecret,
  maskEmail,
  verifyOwnerCredential,
  verifySecret,
} from './secrets.js';
import {
  validateCancelRequest,
  validateConfirmHoldRequest,
  validateCreateHoldRequest,
} from './validation.js';

/** Log entry for non-fatal failures. Never carries secrets, the full email, or the full name. */
export interface HoldLogEntry {
  readonly event: 'notice_failed';
  readonly notice: 'booking_confirmed';
  readonly bookingId: string;
  /** Masked with `maskEmail`. */
  readonly email: string;
}

export interface HoldDeps {
  readonly storage: StoragePort;
  readonly clock: ClockPort;
  readonly email: EmailPort;
  /** The configured Owner_Credential, compared in constant time. */
  readonly ownerCredential: string;
  readonly log?: (entry: HoldLogEntry) => void;
}

export interface CreateHoldResult {
  readonly holdId: HoldId;
  readonly status: 'held';
  readonly expiresAt: Instant;
}

export interface ConfirmHoldResult {
  readonly bookingId: BookingId;
  readonly status: 'confirmed';
  /** Present only in the response that issues it. */
  readonly managementToken?: string;
  /** True on an idempotent replay of a response that issued the token. */
  readonly managementTokenAlreadyIssued?: true;
}

export interface CancelHoldResult {
  readonly holdId: HoldId;
  readonly status: 'cancelled';
}

/** Failures that must not be stored under the Idempotency_Key (retrying may succeed). */
export class Unstored extends Error {
  constructor(readonly error: BookingError) {
    super(error.message);
  }
}

const MAX_REAP_ROUNDS = 20;

export function fail(
  code: BookingError['code'],
  message: string,
  details?: Record<string, unknown>,
): Result<never> {
  return err({ code, message, ...(details === undefined ? {} : { details }) });
}

function clockFailure(): BookingError {
  return {
    code: 'VALIDATION_ERROR',
    message: 'Clock is unavailable.',
    details: { cause: 'clock_failure' },
  };
}

function notConfirmable(hold: Hold | undefined, holdId: string): BookingError {
  if (hold === undefined) {
    return {
      code: 'VALIDATION_ERROR',
      message: 'The Hold does not exist.',
      details: { reason: 'HOLD_NOT_FOUND', holdId },
    };
  }
  return {
    code: 'VALIDATION_ERROR',
    message: `The Hold is not in Booking_Status held (current: ${hold.status}).`,
    details: { reason: 'HOLD_NOT_HELD', holdId, status: hold.status },
  };
}

/** One clock reading per operation (Req 17.1, 17.6). */
export async function readClock(clock: ClockPort): Promise<Result<Instant>> {
  try {
    const parsed = parseIso(await clock.now(), 'clock');
    return parsed.ok ? parsed : err(clockFailure());
  } catch {
    return err(clockFailure());
  }
}

const refsOf = (hold: Hold): BlockRef[] =>
  hold.blocks.map((b) => ({ ...b, holdOrBookingId: hold.id }));

/** Marks a `held` Hold as `expired` and frees its blocks (Req 10.1). */
async function expireHold(storage: StoragePort, hold: Hold): Promise<void> {
  await storage.putHold({ ...hold, status: 'expired' });
  await storage.release(refsOf(hold));
}

const isExpired = (hold: Hold, nowSec: number): boolean => epochSeconds(hold.expiresAt) <= nowSec;

/**
 * Claims all blocks atomically. On conflict, holds that are `held` but past their expiry
 * are expired lazily (Req 10.2, 10.4) and the claim is retried.
 */
export async function claimWithReaping(
  storage: StoragePort,
  claims: Parameters<StoragePort['claim']>[0],
  nowSec: number,
): Promise<ClaimResult> {
  let result = await storage.claim(claims);
  for (let round = 0; round < MAX_REAP_ROUNDS && !result.ok; round++) {
    const failed = result.conflictingBlock;
    const blockers = await storage.listActiveBlocks(failed.staffMemberId, {
      start: failed.start,
      end: failed.end,
    });
    let reaped = false;
    for (const blocker of blockers) {
      const hold = await storage.getHold(blocker.holdOrBookingId as HoldId);
      if (hold?.status === 'held' && isExpired(hold, nowSec)) {
        await expireHold(storage, hold);
        reaped = true;
      }
    }
    if (!reaped) return result;
    result = await storage.claim(claims);
  }
  return result;
}

/** Resolves a start: a UTC instant ("...Z") or a Local_DateTime (Req 20.1-20.4, 20.6). */
export function resolveStart(
  value: string,
  zone: EngineConfig['businessTimeZone'],
): Result<Instant> {
  return value.endsWith('Z') ? parseIso(value, 'start') : toInstant(value, zone, 'start');
}

export interface PlannedBlock extends AppointmentBlock {
  readonly serviceId: ServiceId;
}

/** Validates the slot against Eligible_Staff, Holiday, Time_Off, Working_Hours and lead time. */
export function planSlot(
  config: EngineConfig,
  sequence: readonly ServiceId[],
  assignments: readonly StaffMemberId[],
  start: Instant,
  nowSec: number,
): Result<PlannedBlock[]> {
  const zone = config.businessTimeZone;
  const holidays = new Set(config.holidays.map((h) => h.date));
  const blocks: PlannedBlock[] = [];
  let cursor = epochSeconds(start);

  for (let i = 0; i < sequence.length; i++) {
    const serviceId = sequence[i] as ServiceId;
    const staffId = assignments[i] as StaffMemberId;
    const svc: Service | undefined = config.services.find((s) => s.id === serviceId);
    if (!svc) {
      return fail('VALIDATION_ERROR', 'Service does not exist.', {
        field: 'serviceSequence',
        serviceId,
        reason: 'SERVICE_NOT_FOUND',
      });
    }
    const staff: StaffMember | undefined = config.staff.find((s) => s.id === staffId);
    if (!staff || !svc.eligibleStaff.includes(staffId)) {
      return fail('VALIDATION_ERROR', 'Staff member is not eligible for the service.', {
        field: 'staffAssignments',
        serviceId,
        staffMemberId: staffId,
        reason: 'STAFF_NOT_ELIGIBLE',
      });
    }

    const s = cursor;
    const dutyEnd = s + svc.durationMinutes * 60;
    const blockEnd = dutyEnd + svc.bufferMinutes * 60;
    const parts = toZoned(formatIso(s), zone);
    if (!parts.ok) return parts;
    const date = parts.value.date;
    const where = { serviceId, staffMemberId: staffId, date };

    if (holidays.has(date)) {
      return fail('VALIDATION_ERROR', 'The date is a Holiday.', { ...where, reason: 'HOLIDAY' });
    }
    if (staff.timeOff.some((t) => t.startDate <= date && date <= t.endDate)) {
      return fail('VALIDATION_ERROR', 'The staff member is on Time_Off on that date.', {
        ...where,
        reason: 'TIME_OFF',
      });
    }
    const dow = dayOfWeek(date);
    if (!dow.ok) return dow;
    let inside = false;
    for (const rule of staff.workingHours) {
      if (rule.dayOfWeek !== dow.value) continue;
      const win = expandLocalWindow(date, rule.startLocalTime, rule.endLocalTime, zone);
      if (!win.ok) return win;
      if (
        win.value &&
        epochSeconds(win.value.start) <= s &&
        dutyEnd <= epochSeconds(win.value.end)
      ) {
        inside = true;
        break;
      }
    }
    if (!inside) {
      return fail('VALIDATION_ERROR', 'The start is outside the Working_Hours.', {
        ...where,
        reason: 'OUTSIDE_WORKING_HOURS',
      });
    }

    blocks.push({
      serviceId,
      staffMemberId: staffId,
      start: formatIso(s),
      end: formatIso(blockEnd),
    });
    cursor = blockEnd;
  }

  const earliest = nowSec + config.minimumLeadTimeMinutes * 60;
  if (epochSeconds(start) < earliest) {
    return fail('INSUFFICIENT_LEAD_TIME', 'The start is earlier than now plus the lead time.', {
      earliestStart: formatIso(earliest),
    });
  }
  return ok(blocks);
}

export async function runOp<T>(
  deps: HoldDeps,
  key: Parameters<typeof runIdempotent>[0]['key'],
  payload: unknown,
  now: Instant,
  execute: () => Promise<Result<T>>,
): Promise<IdempotentOutcome<T>> {
  try {
    // The clock is frozen at the instant read at the start of the operation.
    return await runIdempotent<T>({
      storage: deps.storage,
      clock: { now: () => Promise.resolve(now) },
      key,
      payload,
      execute,
    });
  } catch (e) {
    if (e instanceof Unstored) {
      return { result: err(e.error), replayed: false, managementTokenAlreadyIssued: false };
    }
    throw e;
  }
}

export function newId(): string {
  return randomBytes(16).toString('hex');
}

// ---------------------------------------------------------------------------
// createHold
// ---------------------------------------------------------------------------

export async function createHold(
  deps: HoldDeps,
  input: unknown,
): Promise<Result<CreateHoldResult>> {
  const req = validateCreateHoldRequest(input);
  if (!req.ok) return req;

  const config = await deps.storage.getConfig();
  if (!config)
    return fail('VALIDATION_ERROR', 'No configuration is loaded.', { reason: 'CONFIG_NOT_LOADED' });

  // Local-time rules apply before any effect, including idempotency storage (Req 20.6).
  const start = resolveStart(req.value.start, config.businessTimeZone);
  if (!start.ok) return start;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);

  const payload = {
    op: 'createHold',
    serviceSequence: req.value.serviceSequence,
    start: start.value,
    staffAssignments: req.value.staffAssignments,
    customer: req.value.customer,
  };

  const outcome = await runOp<CreateHoldResult>(
    deps,
    req.value.idempotencyKey,
    payload,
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

      const holdId = newId() as HoldId;
      const claim = await claimWithReaping(
        deps.storage,
        plan.value.map((b) => ({
          staffMemberId: b.staffMemberId,
          start: b.start,
          end: b.end,
          holdOrBookingId: holdId,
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

      const code = generateConfirmationCode();
      const expiresAt = addSeconds(now, config.holdDurationMinutes * 60);
      const blocks: AppointmentBlock[] = plan.value.map((b) => ({
        staffMemberId: b.staffMemberId,
        start: b.start,
        end: b.end,
      }));
      const hold: Hold = {
        id: holdId,
        serviceSequence: req.value.serviceSequence,
        blocks,
        customer: req.value.customer,
        status: 'held',
        createdAt: now,
        expiresAt,
        confirmationCodeHash: hashSecret(code),
        failedAttempts: 0,
      };
      const refs = blocks.map((b) => ({ ...b, holdOrBookingId: holdId }));

      let delivered: boolean;
      try {
        await deps.storage.putHold(hold);
        const sent = await deps.email.send({
          to: req.value.customer.email,
          subject: 'Your confirmation code',
          body:
            `Your confirmation code is ${code}. ` +
            `Use it before ${expiresAt} to confirm your appointment.`,
        });
        delivered = sent.delivered;
      } catch {
        delivered = false;
      }
      if (!delivered) {
        await deps.storage.putHold({ ...hold, status: 'cancelled', confirmationCodeHash: '' });
        await deps.storage.release(refs);
        throw new Unstored({
          code: 'VALIDATION_ERROR',
          message: 'The confirmation code could not be delivered.',
          details: { cause: 'email_delivery_failed' },
        });
      }
      return ok({ holdId, status: 'held' as const, expiresAt });
    },
  );
  return outcome.result;
}

// ---------------------------------------------------------------------------
// Shared authorization for confirmHold / cancelHold
// ---------------------------------------------------------------------------

interface Credentials {
  readonly confirmationCode?: string;
  readonly ownerCredential?: string;
}

/** Digest input for the idempotency payload: never the raw secrets. */
function credentialFingerprint(deps: HoldDeps, c: Credentials): Record<string, unknown> {
  return {
    code: c.confirmationCode === undefined ? null : hashSecret(c.confirmationCode),
    owner:
      c.ownerCredential === undefined
        ? null
        : verifyOwnerCredential(c.ownerCredential, deps.ownerCredential),
  };
}

/** Hash compared against when no real Hold exists, so unknown ids cost the same as real ones. */
const DUMMY_HASH = hashSecret('bookbone:dummy-confirmation-code');

/**
 * Runs before any existence or status check. A caller without a valid Owner_Credential learns
 * nothing about the id: unknown, confirmed and cancelled Holds all answer UNAUTHORIZED, and an
 * expired (or expiring) Hold only reveals its state to the holder of the correct code
 * (Req 8.3, 8.11, 11.9, security.md). The failed-attempts counter is not touched here.
 */
function gateUnauthenticated(
  hold: Hold | undefined,
  c: Credentials,
  ownerValid: boolean,
  nowSec: number,
): void {
  if (ownerValid) return;
  const live = hold?.status === 'held' || hold?.status === 'expired';
  const codeOk = verifySecret(
    c.confirmationCode ?? '',
    live ? hold.confirmationCodeHash : DUMMY_HASH,
  );
  if (!live) throw unauthorizedHold();
  // A held, unexpired Hold goes on to authorize() (counts wrong codes). Expiry is only
  // disclosed to the right code holder and never counts as a failed attempt (Req 8.5).
  const expired = hold.status === 'expired' || isExpired(hold, nowSec);
  if (expired && !(c.confirmationCode !== undefined && codeOk)) throw unauthorizedHold();
}

const unauthorizedHold = (): Unstored =>
  new Unstored({ code: 'UNAUTHORIZED', message: 'The credential is not valid.' });

/**
 * Authorizes a code or Owner_Credential for a `held`, unexpired Hold (Req 8.2-8.6, 11.10).
 * The attempt limit applies to every request (even with a correct code). A wrong code adds 1
 * to the counter; a missing or wrong Owner_Credential alone does not.
 */
async function authorize(
  deps: HoldDeps,
  config: EngineConfig,
  hold: Hold,
  c: Credentials,
): Promise<void> {
  if (hold.failedAttempts >= config.maxConfirmationAttempts) {
    throw new Unstored({
      code: 'ATTEMPT_LIMIT_REACHED',
      message: 'The attempt limit for this Hold was reached.',
    });
  }
  if (
    c.ownerCredential !== undefined &&
    verifyOwnerCredential(c.ownerCredential, deps.ownerCredential)
  ) {
    return;
  }
  if (
    c.confirmationCode !== undefined &&
    verifySecret(c.confirmationCode, hold.confirmationCodeHash)
  ) {
    return;
  }
  if (c.confirmationCode !== undefined) {
    const count = await deps.storage.incrementFailedAttempts(hold.id);
    await deps.storage.putHold({ ...hold, failedAttempts: count });
  }
  throw new Unstored({ code: 'UNAUTHORIZED', message: 'The credential is not valid.' });
}

// ---------------------------------------------------------------------------
// confirmHold
// ---------------------------------------------------------------------------

export async function confirmHold(
  deps: HoldDeps,
  input: unknown,
): Promise<Result<ConfirmHoldResult>> {
  const req = validateConfirmHoldRequest(input);
  if (!req.ok) return req;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);
  const holdId = req.value.holdId as HoldId;
  const ownerValid =
    req.value.ownerCredential !== undefined &&
    verifyOwnerCredential(req.value.ownerCredential, deps.ownerCredential);

  const outcome = await runOp<ConfirmHoldResult>(
    deps,
    req.value.idempotencyKey,
    { op: 'confirmHold', holdId, ...credentialFingerprint(deps, req.value) },
    now,
    async () => {
      const config = await deps.storage.getConfig();
      if (!config)
        return fail('VALIDATION_ERROR', 'No configuration is loaded.', {
          reason: 'CONFIG_NOT_LOADED',
        });

      const hold = await deps.storage.getHold(holdId);
      gateUnauthenticated(hold, req.value, ownerValid, nowSec);
      if (hold?.status === 'expired') {
        return fail('HOLD_EXPIRED', 'The Hold expired.', { holdId });
      }
      if (hold?.status !== 'held') return err(notConfirmable(hold, holdId));
      if (isExpired(hold, nowSec)) {
        await expireHold(deps.storage, hold);
        return fail('HOLD_EXPIRED', 'The Hold expired.', { holdId });
      }
      await authorize(deps, config, hold, req.value);

      // Same blocks, no new claim (Req 8.10). The Hold id doubles as the Booking id.
      const token = generateManagementToken();
      const bookingId = hold.id as unknown as BookingId;
      const booking: Booking = {
        id: bookingId,
        serviceSequence: hold.serviceSequence,
        blocks: hold.blocks,
        customer: hold.customer,
        status: 'confirmed',
        managementTokenHash: hashSecret(token),
      };
      await deps.storage.putBooking(booking);
      await deps.storage.putHold({ ...hold, status: 'confirmed', confirmationCodeHash: '' });
      await sendConfirmationNotice(deps, bookingId, hold.customer, hold.blocks);
      return ok({ bookingId, status: 'confirmed' as const, managementToken: token });
    },
  );

  if (!outcome.result.ok) return outcome.result;
  return outcome.replayed && outcome.managementTokenAlreadyIssued
    ? ok({ ...outcome.result.value, managementTokenAlreadyIssued: true as const })
    : outcome.result;
}

/** One notice, no secrets. A failure is logged with a masked email and never reverts (Req 18.5, 18.7). */
async function sendConfirmationNotice(
  deps: HoldDeps,
  bookingId: BookingId,
  customer: Customer,
  blocks: readonly AppointmentBlock[],
): Promise<void> {
  const first = blocks[0];
  let delivered: boolean;
  try {
    const sent = await deps.email.send({
      to: customer.email,
      subject: 'Your appointment is confirmed',
      body: `Your appointment ${bookingId} is confirmed${first ? ` for ${first.start}` : ''}.`,
    });
    delivered = sent.delivered;
  } catch {
    delivered = false;
  }
  if (!delivered) {
    deps.log?.({
      event: 'notice_failed',
      notice: 'booking_confirmed',
      bookingId,
      email: maskEmail(customer.email),
    });
  }
}

// ---------------------------------------------------------------------------
// cancelHold
// ---------------------------------------------------------------------------

export async function cancelHold(
  deps: HoldDeps,
  input: unknown,
): Promise<Result<CancelHoldResult>> {
  const req = validateCancelRequest(input);
  if (!req.ok) return req;

  const clock = await readClock(deps.clock);
  if (!clock.ok) return clock;
  const now = clock.value;
  const nowSec = epochSeconds(now);
  const holdId = req.value.id as HoldId;
  const ownerValid =
    req.value.ownerCredential !== undefined &&
    verifyOwnerCredential(req.value.ownerCredential, deps.ownerCredential);

  const outcome = await runOp<CancelHoldResult>(
    deps,
    req.value.idempotencyKey,
    {
      op: 'cancelHold',
      holdId,
      managementToken: req.value.managementToken !== undefined,
      ...credentialFingerprint(deps, req.value),
    },
    now,
    async () => {
      const config = await deps.storage.getConfig();
      if (!config)
        return fail('VALIDATION_ERROR', 'No configuration is loaded.', {
          reason: 'CONFIG_NOT_LOADED',
        });

      // A Management_Token never cancels a Hold; the status is not revealed (Req 11.9).
      if (req.value.managementToken !== undefined) {
        throw new Unstored({ code: 'UNAUTHORIZED', message: 'The credential is not valid.' });
      }
      const hold = await deps.storage.getHold(holdId);
      gateUnauthenticated(hold, req.value, ownerValid, nowSec);
      if (hold === undefined) return err(notConfirmable(undefined, holdId));
      if (hold.status !== 'held') return err(notConfirmable(hold, holdId));
      if (isExpired(hold, nowSec)) {
        await expireHold(deps.storage, hold);
        return fail('HOLD_EXPIRED', 'The Hold expired.', { holdId });
      }
      await authorize(deps, config, hold, req.value);

      const cancelled: { status: BookingStatus } = { status: 'cancelled' };
      await deps.storage.putHold({ ...hold, ...cancelled, confirmationCodeHash: '' });
      await deps.storage.release(refsOf(hold));
      return ok({ holdId, status: 'cancelled' as const });
    },
  );
  return outcome.result;
}
