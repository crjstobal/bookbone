import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { type BookingEngine, createEngine } from '../engine.js';
import type { Result } from '../errors.js';
import { customerArb } from '../test/arbitraries/index.js';
import type { Instant } from '../types.js';
import {
  isValidEmailFormat,
  validateAvailabilityRequest,
  validateBookDirectRequest,
  validateCancelRequest,
  validateConfirmHoldRequest,
  validateCreateHoldRequest,
  validateRescheduleRequest,
} from './validation.js';

const hold = () => ({
  serviceSequence: ['cut'],
  start: '2026-06-01T10:00:00Z',
  staffAssignments: ['ana'],
  customer: { name: 'Ada', email: 'ada@example.com' },
  idempotencyKey: 'key-1',
});

function fields(r: { ok: boolean; error?: { code: string; details?: Record<string, unknown> } }) {
  expect(r.ok).toBe(false);
  expect(r.error?.code).toBe('VALIDATION_ERROR');
  return r.error?.details?.invalidFields as string[];
}

describe('validateCreateHoldRequest', () => {
  it('accepts a valid request', () => {
    expect(validateCreateHoldRequest(hold()).ok).toBe(true);
  });

  it('names unknown, missing and wrong-type fields', () => {
    const r = validateCreateHoldRequest({
      ...hold(),
      extra: 1,
      start: 5,
      idempotencyKey: undefined,
    });
    expect(fields(r).sort()).toEqual(['extra', 'idempotencyKey', 'start']);
  });

  it('rejects out-of-range customer and key values', () => {
    const r = validateCreateHoldRequest({
      ...hold(),
      customer: { name: '', email: 'nope' },
      idempotencyKey: 'k'.repeat(129),
    });
    expect(fields(r).sort()).toEqual(['customer.email', 'customer.name', 'idempotencyKey']);
  });

  it('rejects a sequence larger than 10 and mismatched staff assignments', () => {
    const big = Array.from({ length: 11 }, (_, i) => `s${i}`);
    expect(fields(validateCreateHoldRequest({ ...hold(), serviceSequence: big }))).toContain(
      'serviceSequence',
    );
    expect(fields(validateCreateHoldRequest({ ...hold(), staffAssignments: ['a', 'b'] }))).toEqual([
      'staffAssignments',
    ]);
  });

  it('rejects non-object input', () => {
    expect(fields(validateCreateHoldRequest(null))).toEqual(['(input)']);
  });

  it('caps invalidFields at 50', () => {
    const junk = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`x${i}`, 1]));
    const r = validateCreateHoldRequest(junk);
    expect(fields(r)).toHaveLength(50);
  });
});

describe('isValidEmailFormat', () => {
  it.each(['a@b', 'ada@example.com', 'a.b+c@sub.example.org'])('accepts %s', (e) => {
    expect(isValidEmailFormat(e)).toBe(true);
  });
  it.each(['ab', '@b.com', 'a@@b.com', 'a b@c.com', 'a@b..c', 'a@-b.com', '.a@b.com'])(
    'rejects %s',
    (e) => {
      expect(isValidEmailFormat(e)).toBe(false);
    },
  );
});

describe('validateAvailabilityRequest', () => {
  const base = { serviceSequence: ['cut'], startDate: '2026-06-01', endDate: '2026-06-07' };

  it('accepts a valid interval, including exactly 31 days', () => {
    expect(validateAvailabilityRequest(base).ok).toBe(true);
    expect(validateAvailabilityRequest({ ...base, endDate: '2026-07-01' }).ok).toBe(true);
  });

  it('rejects end before start', () => {
    const r = validateAvailabilityRequest({ ...base, endDate: '2026-05-31' });
    expect(fields(r)).toEqual(['endDate']);
    expect(!r.ok && r.error.details?.reason).toBe('INVALID_INTERVAL');
  });

  it('rejects more than 31 calendar days', () => {
    const r = validateAvailabilityRequest({ ...base, endDate: '2026-07-02' });
    expect(!r.ok && r.error.details?.reason).toBe('INTERVAL_EXCEEDED');
  });

  it('rejects non-calendar dates and an empty sequence', () => {
    const r = validateAvailabilityRequest({
      ...base,
      startDate: '2026-02-30',
      serviceSequence: [],
    });
    expect(fields(r).sort()).toEqual(['serviceSequence', 'startDate']);
  });
});

describe('other operations', () => {
  it('bookDirect accepts a missing owner credential (authorization is a later check)', () => {
    expect(validateBookDirectRequest(hold()).ok).toBe(true);
    expect(fields(validateBookDirectRequest({ ...hold(), customer: undefined }))).toEqual([
      'customer',
    ]);
  });

  it('confirmHold, cancel, reschedule enforce keys and unknown fields', () => {
    expect(
      validateConfirmHoldRequest({ holdId: 'h', idempotencyKey: 'k', confirmationCode: 'c' }).ok,
    ).toBe(true);
    expect(fields(validateConfirmHoldRequest({ holdId: 'h', idempotencyKey: '' }))).toEqual([
      'idempotencyKey',
    ]);
    expect(fields(validateCancelRequest({ id: 'b', idempotencyKey: 'k', bogus: true }))).toEqual([
      'bogus',
    ]);
    expect(
      validateRescheduleRequest({
        bookingId: 'b',
        newStart: '2026-06-01T10:00',
        idempotencyKey: 'k',
        managementToken: 't',
      }).ok,
    ).toBe(true);
    expect(fields(validateRescheduleRequest({ bookingId: 'b', idempotencyKey: 'k' }))).toEqual([
      'newStart',
    ]);
  });
});

// ---------------------------------------------------------------------------
// Property 11
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

const validConfig = {
  businessTimeZone: 'Europe/Madrid',
  staff: [
    {
      id: 'a',
      capacity: 1,
      workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '17:00' }],
      timeOff: [],
    },
  ],
  services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
  holidays: [],
  minimumLeadTimeMinutes: 0,
  holdDurationMinutes: 10,
  maxConfirmationAttempts: 5,
  idempotencyKeyRetentionMinutes: 1440,
};

const OWNER = 'owner-credential-0123456789';
const fakeClock = { now: () => Promise.resolve('2026-06-01T05:00:00Z' as Instant) };
const fakeEmail = { send: () => Promise.resolve({ delivered: true as const }) };

/** An engine over a non-empty store: configuration, a hold, a booking and idempotency records. */
async function seededEngine(): Promise<{ engine: BookingEngine; storage: MemoryStorageAdapter }> {
  const storage = new MemoryStorageAdapter();
  const engine = createEngine({
    storage,
    clock: fakeClock,
    email: fakeEmail,
    ownerCredential: OWNER,
    logSink: () => undefined,
  });
  const loaded = await engine.loadConfig(validConfig);
  const customer = { name: 'Seed Person', email: 'seed@example.com' };
  const first = await engine.createHold({
    serviceSequence: ['s'],
    start: '2026-06-01T09:00:00Z',
    staffAssignments: ['a'],
    customer,
    idempotencyKey: 'seed-1',
  });
  const second = await engine.createHold({
    serviceSequence: ['s'],
    start: '2026-06-01T10:00:00Z',
    staffAssignments: ['a'],
    customer,
    idempotencyKey: 'seed-2',
  });
  if (!loaded.ok || !first.ok || !second.ok) throw new Error('seeding failed');
  const confirmed = await engine.confirmHold({
    holdId: second.value.holdId,
    ownerCredential: OWNER,
    idempotencyKey: 'seed-3',
  });
  if (!confirmed.ok) throw new Error('seeding failed');
  return { engine, storage };
}

/** Deep copy of every storage collection (config, claims, holds, bookings, idempotency, attempts). */
function snapshot(storage: MemoryStorageAdapter): unknown {
  // The adapter keeps its collections in private fields; reading them is the only way to
  // compare complete state. The optional clock is not state.
  const state = Object.entries(storage as unknown as Rec).filter(([k]) => k !== 'clock');
  return structuredClone(Object.fromEntries(state));
}

interface OpSpec {
  readonly name: string;
  readonly call: (engine: BookingEngine, input: unknown) => Promise<Result<unknown>>;
  readonly base: (customer: { name: string; email: string }, key: string) => Rec;
  readonly required: readonly string[];
  readonly ranges: Readonly<Record<string, readonly unknown[]>>;
  readonly hasCustomer: boolean;
  readonly hasKey: boolean;
}

/** Copy of `rec` without `field`. */
const omit = (rec: Rec, field: string): Rec =>
  Object.fromEntries(Object.entries(rec).filter(([k]) => k !== field));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const text = (n: number) => 'x'.repeat(n);
const keyRange = ['', text(129)];
const bookingBase = (customer: { name: string; email: string }, key: string): Rec => ({
  serviceSequence: ['s'],
  start: '2026-06-01T11:00:00Z',
  staffAssignments: ['a'],
  customer,
  idempotencyKey: key,
});
const bookingRanges = {
  idempotencyKey: keyRange,
  serviceSequence: [[], ids(11)],
  staffAssignments: [[], ids(11)],
  start: ['', text(65)],
};
const bookingRequired = [
  'serviceSequence',
  'start',
  'staffAssignments',
  'customer',
  'idempotencyKey',
];

const OPS: readonly OpSpec[] = [
  {
    name: 'createHold',
    call: (e, i) => e.createHold(i),
    base: bookingBase,
    required: bookingRequired,
    ranges: bookingRanges,
    hasCustomer: true,
    hasKey: true,
  },
  {
    name: 'bookDirect',
    call: (e, i) => e.bookDirect(i),
    base: (c, k) => ({ ...bookingBase(c, k), ownerCredential: OWNER }),
    required: bookingRequired,
    ranges: { ...bookingRanges, ownerCredential: [text(257)] },
    hasCustomer: true,
    hasKey: true,
  },
  {
    name: 'confirmHold',
    call: (e, i) => e.confirmHold(i),
    base: (_c, k) => ({ holdId: 'h1', idempotencyKey: k, confirmationCode: 'abc123' }),
    required: ['holdId', 'idempotencyKey'],
    ranges: { idempotencyKey: keyRange, holdId: ['', text(65)], confirmationCode: [text(257)] },
    hasCustomer: false,
    hasKey: true,
  },
  {
    name: 'cancel',
    call: (e, i) => e.cancel(i),
    base: (_c, k) => ({ id: 'b1', idempotencyKey: k, managementToken: 'token' }),
    required: ['id', 'idempotencyKey'],
    ranges: { idempotencyKey: keyRange, id: ['', text(65)], managementToken: [text(257)] },
    hasCustomer: false,
    hasKey: true,
  },
  {
    name: 'reschedule',
    call: (e, i) => e.reschedule(i),
    base: (_c, k) => ({
      bookingId: 'b1',
      newStart: '2026-06-01T12:00:00Z',
      idempotencyKey: k,
      managementToken: 'token',
    }),
    required: ['bookingId', 'newStart', 'idempotencyKey'],
    ranges: {
      idempotencyKey: keyRange,
      bookingId: ['', text(65)],
      newStart: ['', text(65)],
      staffAssignments: [[], ids(11)],
    },
    hasCustomer: false,
    hasKey: true,
  },
  {
    name: 'getAvailability',
    call: (e, i) => e.getAvailability(i),
    base: () => ({ serviceSequence: ['s'], startDate: '2026-06-01', endDate: '2026-06-03' }),
    required: ['serviceSequence', 'startDate', 'endDate'],
    ranges: { serviceSequence: [[], ids(11)], startDate: [''], endDate: [''] },
    hasCustomer: false,
    hasKey: false,
  },
];

const WRONG_TYPES: readonly unknown[] = [42, true, null];
// 42 is a valid integer for numeric config fields, so configuration uses a string instead.
const CONFIG_WRONG_TYPES: readonly unknown[] = ['42', true, null];
const BAD_NAMES: readonly unknown[] = ['', text(101), 42];
const BAD_EMAILS: readonly unknown[] = [
  'no-at-sign',
  'a@@b.com',
  'a b@c.com',
  `${text(250)}@b.co`,
  'a@',
  7,
];
const BAD_KEYS: readonly unknown[] = [undefined, '', text(129), 42];

interface Mutated {
  readonly input: Rec;
  readonly expected: readonly string[];
}

/** Applies one malformed-input mutation to a valid request and names the field it breaks. */
function mutate(spec: OpSpec, base: Rec, kindPick: number, a: number, b: number): Mutated {
  const kinds = [
    'unknown',
    'missing',
    'wrongType',
    'range',
    ...(spec.hasCustomer ? ['customerName', 'customerEmail'] : []),
    ...(spec.hasKey ? ['key'] : []),
  ];
  const kind = kinds[kindPick % kinds.length] as string;
  const pick = <T>(xs: readonly T[], i: number): T => xs[i % xs.length] as T;
  const withField = (field: string, value: unknown): Rec => ({ ...base, [field]: value });
  switch (kind) {
    case 'unknown': {
      const field = `zz${a}`;
      return { input: withField(field, b), expected: [field] };
    }
    case 'missing': {
      const field = pick(spec.required, a);
      return { input: omit(base, field), expected: [field] };
    }
    case 'wrongType': {
      const field = pick(Object.keys(base), a);
      return { input: withField(field, pick(WRONG_TYPES, b)), expected: [field] };
    }
    case 'range': {
      const field = pick(Object.keys(spec.ranges), a);
      return {
        input: withField(field, pick(spec.ranges[field] as readonly unknown[], b)),
        expected: [field],
      };
    }
    case 'customerName': {
      const customer = { ...(base.customer as Rec), name: pick(BAD_NAMES, a) };
      return { input: withField('customer', customer), expected: ['customer.name'] };
    }
    case 'customerEmail': {
      const customer = { ...(base.customer as Rec), email: pick(BAD_EMAILS, a) };
      return { input: withField('customer', customer), expected: ['customer.email'] };
    }
    default: {
      return {
        input: withField('idempotencyKey', pick(BAD_KEYS, a)),
        expected: ['idempotencyKey'],
      };
    }
  }
}

describe('Feature: booking-engine-core, Property 11: Validation rejects without ever mutating state', () => {
  // **Validates: Requirements 1.2, 1.3, 1.6, 5.6, 5.7, 5.9, 6.2, 7.10, 8.13, 9.8, 14.9, 15.3, 19.1, 19.2, 19.3**
  it('rejects every malformed request with VALIDATION_ERROR and leaves storage identical', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...OPS),
        customerArb,
        fc.stringMatching(/^[a-z0-9-]{1,40}$/),
        fc.nat(1000),
        fc.nat(1000),
        fc.nat(1000),
        async (spec, customer, key, kindPick, a, b) => {
          const { engine, storage } = await seededEngine();
          const { input, expected } = mutate(spec, spec.base(customer, key), kindPick, a, b);
          const before = snapshot(storage);
          const result = await spec.call(engine, input);
          const after = snapshot(storage);

          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.error.code).toBe('VALIDATION_ERROR');
          const named = result.error.details?.invalidFields as string[];
          expect(named.length).toBeLessThanOrEqual(50);
          for (const field of expected) expect(named).toContain(field);
          expect(after).toEqual(before);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('rejects an invalid configuration without replacing the stored one', async () => {
    const configMutations: readonly ((n: number) => Rec)[] = [
      ...['businessTimeZone', 'staff', 'services', 'minimumLeadTimeMinutes'].map(
        (field) =>
          (n: number): Rec => ({ ...validConfig, [field]: CONFIG_WRONG_TYPES[n % 3] }),
      ),
      ...['holdDurationMinutes', 'idempotencyKeyRetentionMinutes'].flatMap((field) => [
        (n: number): Rec => ({ ...validConfig, [field]: CONFIG_WRONG_TYPES[n % 3] }),
        (n: number): Rec => ({ ...validConfig, [field]: n % 2 === 0 ? 0 : 1_000_000 }),
      ]),
      ...['businessTimeZone', 'staff', 'services', 'holdDurationMinutes'].map(
        (field) => () => omit(validConfig, field),
      ),
    ];
    await fc.assert(
      fc.asyncProperty(fc.nat(configMutations.length - 1), fc.nat(1000), async (which, n) => {
        const { engine, storage } = await seededEngine();
        const before = snapshot(storage);
        const result = await engine.loadConfig((configMutations[which] as (n: number) => Rec)(n));
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.code).toBe('VALIDATION_ERROR');
        expect(snapshot(storage)).toEqual(before);
      }),
      { numRuns: 100 },
    );
  });
});
