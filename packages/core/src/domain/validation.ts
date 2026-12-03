// Hand-written input validators for every public operation (Req 19.1-19.4).
// Pure functions: they never touch storage, so validation always runs before any effect.
import { err, ok } from '../errors.js';
import type { BookingError, Result } from '../errors.js';
import { addDays } from '../time/index.js';
import type { Customer, IdempotencyKey, ServiceId, StaffMemberId } from '../types.js';

/** Maximum number of invalid fields named in `details.invalidFields` (Req 19.3). */
export const MAX_INVALID_FIELDS = 50;
export const MAX_SEQUENCE_SIZE = 10;
export const MAX_INTERVAL_DAYS = 31;

const ID_MAX = 64;
const SECRET_MAX = 256;
const START_MAX = 64;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_LOCAL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const EMAIL_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Collects invalid fields (in discovery order) and unknown fields. */
class Collector {
  readonly reasons = new Map<string, string>();
  readonly unknown: string[] = [];

  fail(field: string, reason: string): void {
    if (!this.reasons.has(field)) this.reasons.set(field, reason);
  }

  unknownField(field: string): void {
    this.unknown.push(field);
    this.fail(field, 'UNKNOWN_FIELD');
  }

  get failed(): boolean {
    return this.reasons.size > 0;
  }

  toError(operation: string, extra: Record<string, unknown> = {}): BookingError {
    const all = [...this.reasons.keys()];
    const invalidFields = all.slice(0, MAX_INVALID_FIELDS);
    const reasons: Record<string, string> = {};
    for (const f of invalidFields) reasons[f] = this.reasons.get(f) as string;
    return {
      code: 'VALIDATION_ERROR',
      message: `Invalid input for ${operation}: ${invalidFields.join(', ')}.`,
      details: {
        operation,
        invalidFields,
        reasons,
        ...(this.unknown.length > 0
          ? { unknownFields: this.unknown.slice(0, MAX_INVALID_FIELDS) }
          : {}),
        ...(all.length > MAX_INVALID_FIELDS ? { truncated: true } : {}),
        ...extra,
      },
    };
  }
}

function rejectUnknown(raw: Rec, allowed: readonly string[], prefix: string, c: Collector): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) c.unknownField(prefix + key);
  }
}

function str(
  raw: Rec,
  key: string,
  min: number,
  max: number,
  c: Collector,
  prefix = '',
  required = true,
): string | undefined {
  const v = raw[key];
  const path = prefix + key;
  if (v === undefined) {
    if (required) c.fail(path, 'MISSING_FIELD');
    return undefined;
  }
  if (typeof v !== 'string') {
    c.fail(path, 'WRONG_TYPE');
    return undefined;
  }
  if (v.length < min || v.length > max) {
    c.fail(path, 'OUT_OF_RANGE');
    return undefined;
  }
  return v;
}

function localDate(raw: Rec, key: string, c: Collector): string | undefined {
  const v = str(raw, key, 10, 10, c);
  if (v === undefined) return undefined;
  if (!DATE_RE.test(v) || !addDays(v, 0).ok) {
    c.fail(key, 'INVALID_FORMAT');
    return undefined;
  }
  return v;
}

function idArray(
  raw: Rec,
  key: string,
  min: number,
  max: number,
  c: Collector,
): string[] | undefined {
  const v = raw[key];
  if (v === undefined) {
    c.fail(key, 'MISSING_FIELD');
    return undefined;
  }
  if (!Array.isArray(v)) {
    c.fail(key, 'WRONG_TYPE');
    return undefined;
  }
  if (v.length < min || v.length > max) {
    c.fail(key, 'OUT_OF_RANGE');
    return undefined;
  }
  let good = true;
  v.forEach((item: unknown, i) => {
    if (typeof item !== 'string') {
      c.fail(`${key}[${i}]`, 'WRONG_TYPE');
      good = false;
    } else if (item.length < 1 || item.length > ID_MAX) {
      c.fail(`${key}[${i}]`, 'OUT_OF_RANGE');
      good = false;
    }
  });
  return good ? (v as string[]) : undefined;
}

/** Email format: one "@", non-empty local part (<= 64), dot-separated alphanumeric/hyphen labels. */
export function isValidEmailFormat(email: string): boolean {
  const at = email.indexOf('@');
  if (at < 1 || at !== email.lastIndexOf('@')) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !EMAIL_LOCAL_RE.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return (
    domain.length > 0 && domain.split('.').every((l) => l.length <= 63 && EMAIL_LABEL_RE.test(l))
  );
}

function customer(raw: Rec, key: string, c: Collector): Customer | undefined {
  const v = raw[key];
  if (v === undefined) {
    c.fail(key, 'MISSING_FIELD');
    return undefined;
  }
  if (!isRec(v)) {
    c.fail(key, 'WRONG_TYPE');
    return undefined;
  }
  const prefix = `${key}.`;
  rejectUnknown(v, ['name', 'email'], prefix, c);
  const name = str(v, 'name', 1, 100, c, prefix);
  const email = str(v, 'email', 3, 254, c, prefix);
  if (email !== undefined && !isValidEmailFormat(email)) {
    c.fail(`${prefix}email`, 'INVALID_FORMAT');
    return undefined;
  }
  return name !== undefined && email !== undefined ? { name, email } : undefined;
}

function idempotencyKey(raw: Rec, c: Collector): IdempotencyKey | undefined {
  return str(raw, 'idempotencyKey', 1, 128, c) as IdempotencyKey | undefined;
}

/** Optional secret fields: presence rules are authorization concerns, not schema concerns. */
function optionalSecret(raw: Rec, key: string, c: Collector): string | undefined {
  return str(raw, key, 1, SECRET_MAX, c, '', false);
}

function begin(input: unknown, allowed: readonly string[], c: Collector): Rec | undefined {
  if (!isRec(input)) {
    c.fail('(input)', 'WRONG_TYPE');
    return undefined;
  }
  rejectUnknown(input, allowed, '', c);
  return input;
}

function staffAssignments(
  raw: Rec,
  sequenceLength: number | undefined,
  c: Collector,
): StaffMemberId[] | undefined {
  const ids = idArray(raw, 'staffAssignments', 1, MAX_SEQUENCE_SIZE, c);
  if (ids && sequenceLength !== undefined && ids.length !== sequenceLength) {
    c.fail('staffAssignments', 'LENGTH_MISMATCH');
    return undefined;
  }
  return ids as StaffMemberId[] | undefined;
}

// ---------------------------------------------------------------------------
// Operation schemas
// ---------------------------------------------------------------------------

export interface AvailabilityRequest {
  readonly serviceSequence: readonly ServiceId[];
  /** Local date "YYYY-MM-DD" in the Business_Time_Zone, inclusive. */
  readonly startDate: string;
  /** Local date "YYYY-MM-DD" in the Business_Time_Zone, inclusive. */
  readonly endDate: string;
  readonly staffMemberId?: StaffMemberId;
}

export function validateAvailabilityRequest(input: unknown): Result<AvailabilityRequest> {
  const c = new Collector();
  const raw = begin(input, ['serviceSequence', 'startDate', 'endDate', 'staffMemberId'], c);
  if (!raw) return err(c.toError('getAvailability'));
  const serviceSequence = idArray(raw, 'serviceSequence', 1, MAX_SEQUENCE_SIZE, c);
  const startDate = localDate(raw, 'startDate', c);
  const endDate = localDate(raw, 'endDate', c);
  const staffMemberId = str(raw, 'staffMemberId', 1, ID_MAX, c, '', false);
  if (c.failed || !serviceSequence || !startDate || !endDate) {
    return err(c.toError('getAvailability'));
  }
  // ISO dates compare chronologically as strings.
  if (endDate < startDate) {
    c.fail('endDate', 'INVALID_INTERVAL');
    return err(c.toError('getAvailability', { reason: 'INVALID_INTERVAL' }));
  }
  const lastAllowed = addDays(startDate, MAX_INTERVAL_DAYS - 1);
  if (!lastAllowed.ok || endDate > lastAllowed.value) {
    c.fail('endDate', 'INTERVAL_EXCEEDED');
    return err(
      c.toError('getAvailability', { reason: 'INTERVAL_EXCEEDED', maxDays: MAX_INTERVAL_DAYS }),
    );
  }
  return ok({
    serviceSequence: serviceSequence as ServiceId[],
    startDate,
    endDate,
    ...(staffMemberId === undefined ? {} : { staffMemberId: staffMemberId as StaffMemberId }),
  });
}

export interface CreateHoldRequest {
  readonly serviceSequence: readonly ServiceId[];
  /** Local_DateTime (with optional offset) or UTC instant; resolved later through time/. */
  readonly start: string;
  /** One Staff_Member per service, same order as `serviceSequence`. */
  readonly staffAssignments: readonly StaffMemberId[];
  readonly customer: Customer;
  readonly idempotencyKey: IdempotencyKey;
}

function bookingFields(raw: Rec, c: Collector) {
  const serviceSequence = idArray(raw, 'serviceSequence', 1, MAX_SEQUENCE_SIZE, c);
  const start = str(raw, 'start', 1, START_MAX, c);
  const assignments = staffAssignments(raw, serviceSequence?.length, c);
  const cust = customer(raw, 'customer', c);
  const key = idempotencyKey(raw, c);
  return { serviceSequence, start, assignments, cust, key };
}

export function validateCreateHoldRequest(input: unknown): Result<CreateHoldRequest> {
  const c = new Collector();
  const raw = begin(
    input,
    ['serviceSequence', 'start', 'staffAssignments', 'customer', 'idempotencyKey'],
    c,
  );
  if (!raw) return err(c.toError('createHold'));
  const f = bookingFields(raw, c);
  if (c.failed || !f.serviceSequence || !f.start || !f.assignments || !f.cust || !f.key) {
    return err(c.toError('createHold'));
  }
  return ok({
    serviceSequence: f.serviceSequence as ServiceId[],
    start: f.start,
    staffAssignments: f.assignments,
    customer: f.cust,
    idempotencyKey: f.key,
  });
}

export interface BookDirectRequest extends CreateHoldRequest {
  /** Absent or wrong credentials are an authorization concern, so it is optional here. */
  readonly ownerCredential?: string;
}

export function validateBookDirectRequest(input: unknown): Result<BookDirectRequest> {
  const c = new Collector();
  const raw = begin(
    input,
    [
      'ownerCredential',
      'serviceSequence',
      'start',
      'staffAssignments',
      'customer',
      'idempotencyKey',
    ],
    c,
  );
  if (!raw) return err(c.toError('bookDirect'));
  const ownerCredential = optionalSecret(raw, 'ownerCredential', c);
  const f = bookingFields(raw, c);
  if (c.failed || !f.serviceSequence || !f.start || !f.assignments || !f.cust || !f.key) {
    return err(c.toError('bookDirect'));
  }
  return ok({
    serviceSequence: f.serviceSequence as ServiceId[],
    start: f.start,
    staffAssignments: f.assignments,
    customer: f.cust,
    idempotencyKey: f.key,
    ...(ownerCredential === undefined ? {} : { ownerCredential }),
  });
}

export interface ConfirmHoldRequest {
  readonly holdId: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly confirmationCode?: string;
  readonly ownerCredential?: string;
}

export function validateConfirmHoldRequest(input: unknown): Result<ConfirmHoldRequest> {
  const c = new Collector();
  const raw = begin(input, ['holdId', 'idempotencyKey', 'confirmationCode', 'ownerCredential'], c);
  if (!raw) return err(c.toError('confirmHold'));
  const holdId = str(raw, 'holdId', 1, ID_MAX, c);
  const key = idempotencyKey(raw, c);
  const confirmationCode = optionalSecret(raw, 'confirmationCode', c);
  const ownerCredential = optionalSecret(raw, 'ownerCredential', c);
  if (c.failed || !holdId || !key) return err(c.toError('confirmHold'));
  return ok({
    holdId,
    idempotencyKey: key,
    ...(confirmationCode === undefined ? {} : { confirmationCode }),
    ...(ownerCredential === undefined ? {} : { ownerCredential }),
  });
}

export interface CancelRequest {
  /** Identifier of the Booking or Hold to cancel. */
  readonly id: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly managementToken?: string;
  readonly confirmationCode?: string;
  readonly ownerCredential?: string;
}

export function validateCancelRequest(input: unknown): Result<CancelRequest> {
  const c = new Collector();
  const raw = begin(
    input,
    ['id', 'idempotencyKey', 'managementToken', 'confirmationCode', 'ownerCredential'],
    c,
  );
  if (!raw) return err(c.toError('cancel'));
  const id = str(raw, 'id', 1, ID_MAX, c);
  const key = idempotencyKey(raw, c);
  const managementToken = optionalSecret(raw, 'managementToken', c);
  const confirmationCode = optionalSecret(raw, 'confirmationCode', c);
  const ownerCredential = optionalSecret(raw, 'ownerCredential', c);
  if (c.failed || !id || !key) return err(c.toError('cancel'));
  return ok({
    id,
    idempotencyKey: key,
    ...(managementToken === undefined ? {} : { managementToken }),
    ...(confirmationCode === undefined ? {} : { confirmationCode }),
    ...(ownerCredential === undefined ? {} : { ownerCredential }),
  });
}

export interface RescheduleRequest {
  readonly bookingId: string;
  /** New start: Local_DateTime (with optional offset) or UTC instant. */
  readonly newStart: string;
  /** One Staff_Member per service, same order as the booking's sequence. Optional. */
  readonly staffAssignments?: readonly StaffMemberId[];
  readonly idempotencyKey: IdempotencyKey;
  readonly managementToken?: string;
  readonly confirmationCode?: string;
  readonly ownerCredential?: string;
}

export function validateRescheduleRequest(input: unknown): Result<RescheduleRequest> {
  const c = new Collector();
  const raw = begin(
    input,
    [
      'bookingId',
      'newStart',
      'staffAssignments',
      'idempotencyKey',
      'managementToken',
      'confirmationCode',
      'ownerCredential',
    ],
    c,
  );
  if (!raw) return err(c.toError('reschedule'));
  const bookingId = str(raw, 'bookingId', 1, ID_MAX, c);
  const newStart = str(raw, 'newStart', 1, START_MAX, c);
  const assignments =
    raw.staffAssignments === undefined ? undefined : staffAssignments(raw, undefined, c);
  const key = idempotencyKey(raw, c);
  const managementToken = optionalSecret(raw, 'managementToken', c);
  const confirmationCode = optionalSecret(raw, 'confirmationCode', c);
  const ownerCredential = optionalSecret(raw, 'ownerCredential', c);
  if (c.failed || !bookingId || !newStart || !key) return err(c.toError('reschedule'));
  return ok({
    bookingId,
    newStart,
    idempotencyKey: key,
    ...(assignments === undefined ? {} : { staffAssignments: assignments }),
    ...(managementToken === undefined ? {} : { managementToken }),
    ...(confirmationCode === undefined ? {} : { confirmationCode }),
    ...(ownerCredential === undefined ? {} : { ownerCredential }),
  });
}
