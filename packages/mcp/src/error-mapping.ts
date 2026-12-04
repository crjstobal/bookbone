import type { BookingError } from '@bookbone/core';
import type { ToolErrorCode } from './tool-registry.js';

/** One alternative slot offered after SLOT_UNAVAILABLE (create_booking, book_as_owner only). */
export interface AlternativeSlot {
  /** UTC instant. */
  readonly start: string;
  /** UTC instant. */
  readonly end: string;
  readonly staffMemberId: string;
  readonly businessTimeZone: string;
}

/** A business outcome the Agent can read and act on. */
export interface ToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  /** Written for the Agent: what to do or tell the Customer next. Never empty. */
  readonly nextStep: string;
  /** Only on SLOT_UNAVAILABLE from create_booking and book_as_owner. Set by the dispatcher. */
  readonly alternatives?: readonly AlternativeSlot[];
}

const MAX_INVALID_FIELDS = 50;

/** Keys whose value could be a secret. They are removed from copied details at any depth. */
const SECRET_KEY = /code|token|credential|secret|password|key/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (Array.isArray(value)) return value.map((item) => stripSecrets(item, depth + 1));
  if (!isPlainObject(value)) return value;
  const fieldName = typeof value['field'] === 'string' ? value['field'] : '';
  const fieldIsSecret = SECRET_KEY.test(fieldName);
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    // A validation detail may echo the rejected value of a secret field.
    if (fieldIsSecret && key === 'value') continue;
    out[key] = stripSecrets(inner, depth + 1);
  }
  return out;
}

function copyDetails(
  details: BookingError['details'],
  only?: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (details === undefined) return undefined;
  const clean = stripSecrets(details);
  if (!isPlainObject(clean)) return undefined;
  if (only === undefined) return clean;
  const picked: Record<string, unknown> = {};
  for (const key of only) {
    if (key in clean) picked[key] = clean[key];
  }
  return picked;
}

function build(
  code: ToolErrorCode,
  error: BookingError,
  nextStep: string,
  details: Readonly<Record<string, unknown>> | undefined,
): ToolError {
  return {
    code,
    message: error.message,
    nextStep,
    ...(details === undefined ? {} : { details }),
  };
}

/**
 * Maps an engine error to a Tool_Error. Total over BookingErrorCode: the switch has no
 * `default`, so adding an engine code without an arm fails to compile. The code and message
 * are kept as the engine returned them.
 */
export function mapEngineError(error: BookingError): ToolError {
  switch (error.code) {
    case 'SLOT_UNAVAILABLE':
      return build(
        'SLOT_UNAVAILABLE',
        error,
        'Tell the Customer that slot is taken. Offer the alternatives if any are listed, or call get_availability and let the Customer choose another time.',
        copyDetails(error.details),
      );
    case 'HOLD_EXPIRED':
      return build(
        'HOLD_EXPIRED',
        error,
        'The hold has expired and the slot was released. Call get_availability, then create_booking again with a new idempotencyKey.',
        copyDetails(error.details),
      );
    case 'INSUFFICIENT_LEAD_TIME':
      return build(
        'INSUFFICIENT_LEAD_TIME',
        error,
        'That time is too soon to book. Tell the Customer the earliest start time and call get_availability for a later slot.',
        copyDetails(error.details, ['earliestStart']),
      );
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return build(
        'IDEMPOTENCY_KEY_CONFLICT',
        error,
        'This idempotencyKey was already used for a different request. Generate a new idempotencyKey for a new action, or resend the original request unchanged to retry it.',
        undefined,
      );
    case 'ATTEMPT_LIMIT_REACHED':
      return build(
        'ATTEMPT_LIMIT_REACHED',
        error,
        'Stop retrying. Tell the Customer the attempt limit was reached and ask them to start a new booking.',
        undefined,
      );
    case 'DEADLINE_PASSED':
      return build(
        'DEADLINE_PASSED',
        error,
        'The change deadline has passed. Tell the Customer to contact the business directly.',
        copyDetails(error.details, ['limit']),
      );
    case 'UNAUTHORIZED':
      return build(
        'UNAUTHORIZED',
        error,
        'The credential was not accepted. Ask the Customer to re-read the code or token exactly as they received it and try again.',
        undefined,
      );
    case 'VALIDATION_ERROR':
      return build(
        'VALIDATION_ERROR',
        error,
        'The request was understood but a value is not acceptable. Read details, fix the named fields or ask the Customer, and call again.',
        copyDetails(error.details),
      );
    case 'LOCAL_TIME_NONEXISTENT':
      return build(
        'LOCAL_TIME_NONEXISTENT',
        error,
        'That local time does not exist because the clocks change at that moment. Ask the Customer for another time.',
        copyDetails(error.details),
      );
    case 'LOCAL_TIME_AMBIGUOUS':
      return build(
        'LOCAL_TIME_AMBIGUOUS',
        error,
        'That local time happens twice because the clocks change. Ask the Customer which offset applies, then repeat the call with the start time including that offset (one of details.offsets).',
        copyDetails(error.details),
      );
  }
}

/** Names each invalid field (up to 50). Never calls the engine. */
export function invalidInputError(
  invalidFields: ReadonlyArray<{ field: string; reason: string }>,
): ToolError {
  const fields = invalidFields
    .slice(0, MAX_INVALID_FIELDS)
    .map(({ field, reason }) => ({ field, reason }));
  const names = fields.map((f) => f.field).join(', ');
  return {
    code: 'INVALID_INPUT',
    message: `Invalid input: ${names === '' ? 'the request is malformed' : names}.`,
    details: { invalidFields: fields },
    nextStep:
      'Fix the fields listed in details.invalidFields and call the tool again. Do not guess values; ask the Customer if one is missing.',
  };
}

/** Fixed message: no stack trace, no path, no exception text. */
export function internalError(): ToolError {
  return {
    code: 'INTERNAL_ERROR',
    message: 'The server hit an unexpected problem.',
    nextStep:
      'Tell the Customer something went wrong on our side. Retry once with the same idempotencyKey; if it fails again, ask them to contact the business.',
  };
}
