// Tool_Registry: every Tool_Definition in one module.
// SDK-independent: no MCP SDK, no schema library, no @bookbone/core import. Schemas are plain
// JSON Schema data; each tool has a hand-written Strict_Validation function that must agree
// with its input schema (tool-registry.test.ts checks that they do not drift).
import {
  collect,
  FieldCollector,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  rejectUnknownFields,
  requireIdempotencyKey,
  requireInteger,
  requireIsoDateTime,
  requireString,
  requireStringArray,
  type RawRecord,
  type ValidationOutcome,
  isRecord,
} from './validation.js';

/** The ten engine error codes plus `INVALID_INPUT` and `INTERNAL_ERROR`. */
export type ToolErrorCode =
  | 'SLOT_UNAVAILABLE'
  | 'HOLD_EXPIRED'
  | 'INSUFFICIENT_LEAD_TIME'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'ATTEMPT_LIMIT_REACHED'
  | 'DEADLINE_PASSED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR'
  | 'LOCAL_TIME_NONEXISTENT'
  | 'LOCAL_TIME_AMBIGUOUS'
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR';

/** Stable, testable set of Tool_Error codes (Requirement 8.8). */
export const TOOL_ERROR_CODES: readonly ToolErrorCode[] = [
  'SLOT_UNAVAILABLE',
  'HOLD_EXPIRED',
  'INSUFFICIENT_LEAD_TIME',
  'IDEMPOTENCY_KEY_CONFLICT',
  'ATTEMPT_LIMIT_REACHED',
  'DEADLINE_PASSED',
  'UNAUTHORIZED',
  'VALIDATION_ERROR',
  'LOCAL_TIME_NONEXISTENT',
  'LOCAL_TIME_AMBIGUOUS',
  'INVALID_INPUT',
  'INTERNAL_ERROR',
];

/** Plain JSON Schema document (Draft 2020-12 object form), no SDK, no schema library. */
export type JsonSchemaDoc = Readonly<Record<string, unknown>>;

export interface StrictValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  /** Present when ok is false: up to 50 field names, each with a reason. */
  readonly invalidFields?: ReadonlyArray<{ readonly field: string; readonly reason: string }>;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  /** snake_case, verb first. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaDoc;
  readonly outputSchema: JsonSchemaDoc;
  readonly kind: 'public' | 'owner';
  /** True means `inputSchema` requires `idempotencyKey`. */
  readonly mutates: boolean;
  /** True only for `create_booking` and `book_as_owner`. */
  readonly includesAlternativeSlots: boolean;
  validate(input: unknown): StrictValidationResult<TInput>;
  /** Phantom marker so `TOutput` is part of the type; never set at runtime. */
  readonly _output?: TOutput;
}

// ---------------------------------------------------------------------------
// Input value types
// ---------------------------------------------------------------------------

export interface CustomerInput {
  readonly name: string;
  readonly email: string;
}

export interface ListServicesInput {
  readonly [key: string]: never;
}

export interface GetAvailabilityInput {
  readonly serviceSequence: readonly string[];
  readonly startDate: string;
  readonly endDate: string;
  readonly staffMemberId?: string;
  readonly limit?: number;
}

export interface CreateBookingInput {
  readonly serviceSequence: readonly string[];
  readonly start: string;
  readonly staffAssignments: readonly string[];
  readonly customer: CustomerInput;
  readonly idempotencyKey: string;
}

export interface BookAsOwnerInput extends CreateBookingInput {
  readonly ownerKey: string;
}

export interface ConfirmBookingInput {
  readonly holdId: string;
  readonly confirmationCode: string;
  readonly idempotencyKey: string;
}

export interface ConfirmHoldAsOwnerInput {
  readonly holdId: string;
  readonly ownerKey: string;
  readonly idempotencyKey: string;
}

export interface CancelBookingInput {
  readonly id: string;
  readonly managementToken?: string;
  readonly confirmationCode?: string;
  readonly idempotencyKey: string;
}

export interface CancelAsOwnerInput {
  readonly id: string;
  readonly ownerKey: string;
  readonly idempotencyKey: string;
}

export interface RescheduleBookingInput {
  readonly bookingId: string;
  readonly newStart: string;
  readonly staffAssignments?: readonly string[];
  readonly managementToken: string;
  readonly idempotencyKey: string;
}

export interface RescheduleAsOwnerInput {
  readonly bookingId: string;
  readonly newStart: string;
  readonly staffAssignments?: readonly string[];
  readonly ownerKey: string;
  readonly idempotencyKey: string;
}

// ---------------------------------------------------------------------------
// Limits (mirror the engine's own schema limits)
// ---------------------------------------------------------------------------

const ID_MAX = 64;
const SECRET_MAX = 256;
const SEQUENCE_MAX = 10;
const LIMIT_MIN = 1;
const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 50;
const NAME_MAX = 100;
const EMAIL_MIN = 3;
const EMAIL_MAX = 254;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// JSON Schema building blocks
// ---------------------------------------------------------------------------

const idSchema: JsonSchemaDoc = { type: 'string', minLength: 1, maxLength: ID_MAX };
const secretSchema: JsonSchemaDoc = { type: 'string', minLength: 1, maxLength: SECRET_MAX };
const idempotencyKeySchema: JsonSchemaDoc = {
  type: 'string',
  minLength: IDEMPOTENCY_KEY_MIN,
  maxLength: IDEMPOTENCY_KEY_MAX,
  description:
    'One key per intended action, chosen by the Agent. Reuse the same key when retrying that action.',
};
const ownerKeySchema: JsonSchemaDoc = {
  type: 'string',
  minLength: 1,
  maxLength: SECRET_MAX,
  description: 'The business owner key. Only the business owner may supply it.',
};
const dateSchema: JsonSchemaDoc = {
  type: 'string',
  pattern: '^\\d{4}-\\d{2}-\\d{2}$',
  description: 'Local calendar date YYYY-MM-DD in the business time zone.',
};
const startTimeSchema: JsonSchemaDoc = {
  type: 'string',
  minLength: 1,
  maxLength: 64,
  description:
    'ISO 8601 date-time. With a UTC offset (for example 2026-12-08T10:00:00+01:00) it is exact. Without an offset it is a local time in the business time zone.',
};
const idArraySchema = (min: number): JsonSchemaDoc => ({
  type: 'array',
  minItems: min,
  maxItems: SEQUENCE_MAX,
  items: idSchema,
});
const customerSchema: JsonSchemaDoc = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: NAME_MAX },
    email: { type: 'string', minLength: EMAIL_MIN, maxLength: EMAIL_MAX },
  },
};

const instantSchema: JsonSchemaDoc = { type: 'string', format: 'date-time' };
const timeZoneSchema: JsonSchemaDoc = {
  type: 'string',
  description: 'IANA name of the business time zone.',
};
const staffAssignmentsOutSchema: JsonSchemaDoc = {
  type: 'array',
  description: 'Staff member identifier for each service, in sequence order.',
  items: { type: 'string' },
};

function objectSchema(
  properties: Readonly<Record<string, JsonSchemaDoc>>,
  required: readonly string[],
  extra: Readonly<Record<string, unknown>> = {},
): JsonSchemaDoc {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    properties,
    required,
    ...extra,
  };
}

function outputSchema(
  properties: Readonly<Record<string, JsonSchemaDoc>>,
  required: readonly string[],
): JsonSchemaDoc {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties,
    required,
  };
}

// ---------------------------------------------------------------------------
// Validation helpers local to this module
// ---------------------------------------------------------------------------

function requireDate(raw: RawRecord, key: string, c: FieldCollector): string | undefined {
  const v = requireString(raw, key, 10, 10, c);
  if (v === undefined) return undefined;
  if (!DATE_RE.test(v)) {
    c.fail(key, 'INVALID_FORMAT');
    return undefined;
  }
  return v;
}

function requireCustomer(raw: RawRecord, c: FieldCollector): CustomerInput | undefined {
  const v = raw['customer'];
  if (v === undefined) {
    c.fail('customer', 'MISSING_FIELD');
    return undefined;
  }
  if (!isRecord(v)) {
    c.fail('customer', 'WRONG_TYPE');
    return undefined;
  }
  rejectUnknownFields(v, ['name', 'email'], c, 'customer.');
  const name = requireString(v, 'name', 1, NAME_MAX, c, { prefix: 'customer.' });
  const email = requireString(v, 'email', EMAIL_MIN, EMAIL_MAX, c, { prefix: 'customer.' });
  if (email !== undefined && !/^[^@\s]+@[^@\s]+$/.test(email)) {
    c.fail('customer.email', 'INVALID_FORMAT');
    return undefined;
  }
  return name !== undefined && email !== undefined ? { name, email } : undefined;
}

function toResult<T>(outcome: ValidationOutcome<T>): StrictValidationResult<T> {
  return outcome;
}

/** Builds the fields shared by `create_booking` and `book_as_owner`. */
function readBookingFields(raw: RawRecord, c: FieldCollector): CreateBookingInput | undefined {
  const serviceSequence = requireStringArray(raw, 'serviceSequence', 1, SEQUENCE_MAX, ID_MAX, c);
  const start = requireIsoDateTime(raw, 'start', c);
  const staffAssignments = requireStringArray(raw, 'staffAssignments', 1, SEQUENCE_MAX, ID_MAX, c);
  if (
    serviceSequence !== undefined &&
    staffAssignments !== undefined &&
    serviceSequence.length !== staffAssignments.length
  ) {
    c.fail('staffAssignments', 'LENGTH_MISMATCH');
  }
  const customer = requireCustomer(raw, c);
  const idempotencyKey = requireIdempotencyKey(raw, c);
  if (
    c.failed ||
    !serviceSequence ||
    !start ||
    !staffAssignments ||
    !customer ||
    idempotencyKey === undefined
  ) {
    return undefined;
  }
  return { serviceSequence, start, staffAssignments, customer, idempotencyKey };
}

const BOOKING_PROPERTIES: Readonly<Record<string, JsonSchemaDoc>> = {
  serviceSequence: idArraySchema(1),
  start: startTimeSchema,
  staffAssignments: idArraySchema(1),
  customer: customerSchema,
  idempotencyKey: idempotencyKeySchema,
};
const BOOKING_REQUIRED = [
  'serviceSequence',
  'start',
  'staffAssignments',
  'customer',
  'idempotencyKey',
] as const;
const BOOKING_FIELDS = BOOKING_REQUIRED;

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

const slotOutSchema: JsonSchemaDoc = {
  type: 'object',
  properties: {
    start: instantSchema,
    end: instantSchema,
    businessTimeZone: timeZoneSchema,
    staffAssignments: staffAssignmentsOutSchema,
  },
  required: ['start', 'end', 'businessTimeZone', 'staffAssignments'],
};

const bookingOut = outputSchema(
  {
    bookingId: { type: 'string' },
    status: { const: 'confirmed' },
    start: instantSchema,
    end: instantSchema,
    businessTimeZone: timeZoneSchema,
    staffAssignments: staffAssignmentsOutSchema,
    managementToken: { type: 'string' },
    nextStep: { type: 'string' },
  },
  ['bookingId', 'status', 'start', 'end', 'businessTimeZone', 'staffAssignments'],
);

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const MUTATING_NOTE =
  'Generate one idempotencyKey per intended action and reuse the same key if you retry that action.';
const OWNER_NOTE =
  'For the business owner only. Do not use this tool for a Customer, and never ask a Customer for the owner key.';

const listServices: ToolDefinition<ListServicesInput> = {
  name: 'list_services',
  description:
    'Lists the services the business offers and its staff. Returns the business time zone, and for each service its identifier, duration and buffer in minutes, and eligible staff identifiers, plus every staff member identifier. Changes nothing. Tell the Customer which services exist and ask which one they want.',
  inputSchema: objectSchema({}, []),
  outputSchema: outputSchema(
    {
      businessTimeZone: timeZoneSchema,
      services: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            durationMinutes: { type: 'integer' },
            bufferMinutes: { type: 'integer' },
            staffMemberIds: { type: 'array', items: { type: 'string' } },
            displayName: { type: 'string' },
            description: { type: 'string' },
            displayPrice: { type: 'string' },
          },
          required: ['id', 'durationMinutes', 'bufferMinutes', 'staffMemberIds'],
        },
      },
      staff: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string' }, displayName: { type: 'string' } },
          required: ['id'],
        },
      },
    },
    ['businessTimeZone', 'services', 'staff'],
  ),
  kind: 'public',
  mutates: false,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(collect<ListServicesInput>(input, [], () => ({}) as ListServicesInput)),
};

const getAvailability: ToolDefinition<GetAvailabilityInput> = {
  name: 'get_availability',
  description:
    'Finds free appointment slots for one to ten services booked back to back, between two local dates (at most 31 days). Returns slots in ascending start order, each with UTC start and end instants, the business time zone and the staff member for each service, plus the total found and a truncated flag. Changes nothing. Offer the Customer a few of these slots and ask which one they want.',
  inputSchema: objectSchema(
    {
      serviceSequence: idArraySchema(1),
      startDate: dateSchema,
      endDate: dateSchema,
      staffMemberId: idSchema,
      limit: {
        type: 'integer',
        minimum: LIMIT_MIN,
        maximum: LIMIT_MAX,
        default: LIMIT_DEFAULT,
      },
    },
    ['serviceSequence', 'startDate', 'endDate'],
  ),
  outputSchema: outputSchema(
    {
      slots: { type: 'array', items: slotOutSchema },
      total: { type: 'integer', minimum: 0 },
      truncated: { type: 'boolean' },
      businessTimeZone: timeZoneSchema,
    },
    ['slots', 'total', 'truncated', 'businessTimeZone'],
  ),
  kind: 'public',
  mutates: false,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<GetAvailabilityInput>(
        input,
        ['serviceSequence', 'startDate', 'endDate', 'staffMemberId', 'limit'],
        (raw, c) => {
          const serviceSequence = requireStringArray(
            raw,
            'serviceSequence',
            1,
            SEQUENCE_MAX,
            ID_MAX,
            c,
          );
          const startDate = requireDate(raw, 'startDate', c);
          const endDate = requireDate(raw, 'endDate', c);
          const staffMemberId = requireString(raw, 'staffMemberId', 1, ID_MAX, c, {
            required: false,
          });
          const limit = requireInteger(raw, 'limit', LIMIT_MIN, LIMIT_MAX, c, false);
          if (c.failed || !serviceSequence || !startDate || !endDate) return undefined;
          return {
            serviceSequence,
            startDate,
            endDate,
            ...(staffMemberId !== undefined ? { staffMemberId } : {}),
            ...(limit !== undefined ? { limit } : {}),
          };
        },
      ),
    ),
};

const createBooking: ToolDefinition<CreateBookingInput> = {
  name: 'create_booking',
  description: `Reserves a slot for a Customer as a hold. It does NOT confirm a booking. Returns the hold identifier, status "held", the expiry instant in UTC, the business time zone and a nextStep. The system emails a confirmation code to the Customer; you cannot see it. Tell the Customer to check their email, ask them for the code, and call confirm_booking before the hold expires. Never guess or invent the code. If the slot is taken, the error lists nearby alternatives. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(BOOKING_PROPERTIES, BOOKING_REQUIRED),
  outputSchema: outputSchema(
    {
      holdId: { type: 'string' },
      status: { const: 'held' },
      expiresAt: instantSchema,
      businessTimeZone: timeZoneSchema,
      nextStep: { type: 'string' },
    },
    ['holdId', 'status', 'expiresAt', 'businessTimeZone', 'nextStep'],
  ),
  kind: 'public',
  mutates: true,
  includesAlternativeSlots: true,
  validate: (input) =>
    toResult(collect<CreateBookingInput>(input, BOOKING_FIELDS, readBookingFields)),
};

const confirmBooking: ToolDefinition<ConfirmBookingInput> = {
  name: 'confirm_booking',
  description: `Confirms a hold using the confirmation code the Customer received by email. Returns the booking identifier, status "confirmed" and, on the first confirmation only, a management token. Give the management token to the Customer and tell them it is needed to cancel or reschedule and cannot be shown again. A repeat of the same call returns managementTokenAlreadyIssued instead of the token. Only the Customer can supply the code; ask them for it and never guess it. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    {
      holdId: idSchema,
      confirmationCode: secretSchema,
      idempotencyKey: idempotencyKeySchema,
    },
    ['holdId', 'confirmationCode', 'idempotencyKey'],
  ),
  outputSchema: outputSchema(
    {
      bookingId: { type: 'string' },
      status: { const: 'confirmed' },
      managementToken: { type: 'string' },
      managementTokenAlreadyIssued: { type: 'boolean' },
      nextStep: { type: 'string' },
    },
    ['bookingId', 'status'],
  ),
  kind: 'public',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<ConfirmBookingInput>(
        input,
        ['holdId', 'confirmationCode', 'idempotencyKey'],
        (raw, c) => {
          const holdId = requireString(raw, 'holdId', 1, ID_MAX, c);
          const confirmationCode = requireString(raw, 'confirmationCode', 1, SECRET_MAX, c);
          const idempotencyKey = requireIdempotencyKey(raw, c);
          if (c.failed || !holdId || !confirmationCode || idempotencyKey === undefined) {
            return undefined;
          }
          return { holdId, confirmationCode, idempotencyKey };
        },
      ),
    ),
};

const cancelBooking: ToolDefinition<CancelBookingInput> = {
  name: 'cancel_booking',
  description: `Cancels a hold or a confirmed booking and frees the slot at once. Pass the id plus exactly one proof: the managementToken for a confirmed booking, or the confirmationCode for a hold. Returns the id and status "cancelled". Tell the Customer the cancellation is done. If the cancellation deadline has passed, tell the Customer to contact the business. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    {
      id: idSchema,
      managementToken: secretSchema,
      confirmationCode: secretSchema,
      idempotencyKey: idempotencyKeySchema,
    },
    ['id', 'idempotencyKey'],
    { oneOf: [{ required: ['managementToken'] }, { required: ['confirmationCode'] }] },
  ),
  outputSchema: outputSchema({ id: { type: 'string' }, status: { const: 'cancelled' } }, [
    'id',
    'status',
  ]),
  kind: 'public',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<CancelBookingInput>(
        input,
        ['id', 'managementToken', 'confirmationCode', 'idempotencyKey'],
        (raw, c) => {
          const id = requireString(raw, 'id', 1, ID_MAX, c);
          const managementToken = requireString(raw, 'managementToken', 1, SECRET_MAX, c, {
            required: false,
          });
          const confirmationCode = requireString(raw, 'confirmationCode', 1, SECRET_MAX, c, {
            required: false,
          });
          const idempotencyKey = requireIdempotencyKey(raw, c);
          const present =
            (raw['managementToken'] !== undefined ? 1 : 0) +
            (raw['confirmationCode'] !== undefined ? 1 : 0);
          if (present === 0) c.fail('managementToken', 'MISSING_FIELD');
          if (present === 2) c.fail('confirmationCode', 'CONFLICTS_WITH_MANAGEMENT_TOKEN');
          if (c.failed || !id || idempotencyKey === undefined) return undefined;
          return {
            id,
            idempotencyKey,
            ...(managementToken !== undefined ? { managementToken } : {}),
            ...(confirmationCode !== undefined ? { confirmationCode } : {}),
          };
        },
      ),
    ),
};

function readReschedule(
  raw: RawRecord,
  c: FieldCollector,
  secretKey: 'managementToken' | 'ownerKey',
): (RescheduleBookingInput & RescheduleAsOwnerInput) | undefined {
  const bookingId = requireString(raw, 'bookingId', 1, ID_MAX, c);
  const newStart = requireIsoDateTime(raw, 'newStart', c);
  const staffAssignments = requireStringArray(
    raw,
    'staffAssignments',
    1,
    SEQUENCE_MAX,
    ID_MAX,
    c,
    false,
  );
  const secret = requireString(raw, secretKey, 1, SECRET_MAX, c);
  const idempotencyKey = requireIdempotencyKey(raw, c);
  if (c.failed || !bookingId || !newStart || !secret || idempotencyKey === undefined) {
    return undefined;
  }
  // Both secret fields are set to the presented value so one reader serves both tools;
  // each tool's `validate` narrows the result to its own type.
  return {
    bookingId,
    newStart,
    managementToken: secret,
    ownerKey: secret,
    idempotencyKey,
    ...(staffAssignments !== undefined ? { staffAssignments } : {}),
  };
}

const rescheduleBooking: ToolDefinition<RescheduleBookingInput> = {
  name: 'reschedule_booking',
  description: `Moves a confirmed booking to a new start time, optionally with new staff per service, using the management token the Customer received at confirmation. Returns the booking identifier, status "confirmed", the new start in UTC, the staff assignments and the business time zone. If the new slot is taken the booking stays unchanged. Tell the Customer the new time. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    {
      bookingId: idSchema,
      newStart: startTimeSchema,
      staffAssignments: idArraySchema(1),
      managementToken: secretSchema,
      idempotencyKey: idempotencyKeySchema,
    },
    ['bookingId', 'newStart', 'managementToken', 'idempotencyKey'],
  ),
  outputSchema: bookingOut,
  kind: 'public',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<RescheduleBookingInput>(
        input,
        ['bookingId', 'newStart', 'staffAssignments', 'managementToken', 'idempotencyKey'],
        (raw, c) => {
          const r = readReschedule(raw, c, 'managementToken');
          if (!r) return undefined;
          return {
            bookingId: r.bookingId,
            newStart: r.newStart,
            managementToken: r.managementToken,
            idempotencyKey: r.idempotencyKey,
            ...(r.staffAssignments !== undefined ? { staffAssignments: r.staffAssignments } : {}),
          };
        },
      ),
    ),
};

const bookAsOwner: ToolDefinition<BookAsOwnerInput> = {
  name: 'book_as_owner',
  description: `Books a confirmed appointment directly, with no hold and no customer code. ${OWNER_NOTE} Returns the booking identifier, status "confirmed", times in UTC with the business time zone and the management token (shown in this response only). If the slot is taken the error lists nearby alternatives. ${MUTATING_NOTE}`,
  inputSchema: objectSchema({ ...BOOKING_PROPERTIES, ownerKey: ownerKeySchema }, [
    ...BOOKING_REQUIRED,
    'ownerKey',
  ]),
  outputSchema: bookingOut,
  kind: 'owner',
  mutates: true,
  includesAlternativeSlots: true,
  validate: (input) =>
    toResult(
      collect<BookAsOwnerInput>(input, [...BOOKING_FIELDS, 'ownerKey'], (raw, c) => {
        const base = readBookingFields(raw, c);
        const ownerKey = requireString(raw, 'ownerKey', 1, SECRET_MAX, c);
        if (!base || ownerKey === undefined || c.failed) return undefined;
        return { ...base, ownerKey };
      }),
    ),
};

const confirmHoldAsOwner: ToolDefinition<ConfirmHoldAsOwnerInput> = {
  name: 'confirm_hold_as_owner',
  description: `Confirms an existing hold without the customer code. ${OWNER_NOTE} Returns the booking identifier and status "confirmed", and the management token in this response only. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    { holdId: idSchema, ownerKey: ownerKeySchema, idempotencyKey: idempotencyKeySchema },
    ['holdId', 'ownerKey', 'idempotencyKey'],
  ),
  outputSchema: outputSchema(
    {
      bookingId: { type: 'string' },
      status: { const: 'confirmed' },
      managementToken: { type: 'string' },
      managementTokenAlreadyIssued: { type: 'boolean' },
      nextStep: { type: 'string' },
    },
    ['bookingId', 'status'],
  ),
  kind: 'owner',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<ConfirmHoldAsOwnerInput>(
        input,
        ['holdId', 'ownerKey', 'idempotencyKey'],
        (raw, c) => {
          const holdId = requireString(raw, 'holdId', 1, ID_MAX, c);
          const ownerKey = requireString(raw, 'ownerKey', 1, SECRET_MAX, c);
          const idempotencyKey = requireIdempotencyKey(raw, c);
          if (c.failed || !holdId || !ownerKey || idempotencyKey === undefined) return undefined;
          return { holdId, ownerKey, idempotencyKey };
        },
      ),
    ),
};

const cancelAsOwner: ToolDefinition<CancelAsOwnerInput> = {
  name: 'cancel_as_owner',
  description: `Cancels a hold or booking by identifier and frees the slot at once. ${OWNER_NOTE} Returns the id and status "cancelled". ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    { id: idSchema, ownerKey: ownerKeySchema, idempotencyKey: idempotencyKeySchema },
    ['id', 'ownerKey', 'idempotencyKey'],
  ),
  outputSchema: outputSchema({ id: { type: 'string' }, status: { const: 'cancelled' } }, [
    'id',
    'status',
  ]),
  kind: 'owner',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<CancelAsOwnerInput>(input, ['id', 'ownerKey', 'idempotencyKey'], (raw, c) => {
        const id = requireString(raw, 'id', 1, ID_MAX, c);
        const ownerKey = requireString(raw, 'ownerKey', 1, SECRET_MAX, c);
        const idempotencyKey = requireIdempotencyKey(raw, c);
        if (c.failed || !id || !ownerKey || idempotencyKey === undefined) return undefined;
        return { id, ownerKey, idempotencyKey };
      }),
    ),
};

const rescheduleAsOwner: ToolDefinition<RescheduleAsOwnerInput> = {
  name: 'reschedule_as_owner',
  description: `Moves a confirmed booking to a new start time, optionally with new staff per service, without the management token. ${OWNER_NOTE} Returns the booking identifier, status "confirmed", the new start in UTC, the staff assignments and the business time zone. ${MUTATING_NOTE}`,
  inputSchema: objectSchema(
    {
      bookingId: idSchema,
      newStart: startTimeSchema,
      staffAssignments: idArraySchema(1),
      ownerKey: ownerKeySchema,
      idempotencyKey: idempotencyKeySchema,
    },
    ['bookingId', 'newStart', 'ownerKey', 'idempotencyKey'],
  ),
  outputSchema: bookingOut,
  kind: 'owner',
  mutates: true,
  includesAlternativeSlots: false,
  validate: (input) =>
    toResult(
      collect<RescheduleAsOwnerInput>(
        input,
        ['bookingId', 'newStart', 'staffAssignments', 'ownerKey', 'idempotencyKey'],
        (raw, c) => {
          const r = readReschedule(raw, c, 'ownerKey');
          if (!r) return undefined;
          return {
            bookingId: r.bookingId,
            newStart: r.newStart,
            ownerKey: r.ownerKey,
            idempotencyKey: r.idempotencyKey,
            ...(r.staffAssignments !== undefined ? { staffAssignments: r.staffAssignments } : {}),
          };
        },
      ),
    ),
};

/** The ten tools of Requirement 2.1, public tools first. */
export const TOOL_REGISTRY: readonly ToolDefinition[] = [
  listServices,
  getAvailability,
  createBooking,
  confirmBooking,
  cancelBooking,
  rescheduleBooking,
  bookAsOwner,
  confirmHoldAsOwner,
  cancelAsOwner,
  rescheduleAsOwner,
];
