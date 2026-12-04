import { err, ok } from '@bookbone/core';
import type {
  BookDirectResult,
  BookingEngine,
  BookingError,
  Customer,
  Result,
  ServiceId,
  StaffMemberId,
} from '@bookbone/core';

/**
 * One confirmed table booking created at demo start.
 *
 * Every `start` is a local wall-clock time in `Asia/Tokyo` ("YYYY-MM-DDTHH:mm"). The default
 * Fixed_Clock instant (2026-12-07T09:00:00Z) is Monday 18:00 in Tokyo, a closed day, so all
 * starts fall on Tuesday 2026-12-08 or later, well past the 120 minute minimum lead time. Each
 * appointment, buffer included, fits inside lunch (11:30-14:30) or dinner (17:30-22:00), avoids
 * Monday 2026-12-14 and the 2026-12-31 holiday, and uses a table eligible for its party size.
 */
export interface SeedAppointment {
  readonly serviceSequence: readonly ServiceId[];
  /** One table per service, same order as `serviceSequence`. */
  readonly staffAssignments: readonly StaffMemberId[];
  readonly start: string;
  /** Fictional customer. Emails use the reserved domain example.com only. */
  readonly customer: Customer;
  /** Fixed per appointment so that seeding twice leaves one booking each. */
  readonly idempotencyKey: string;
}

const partyOf2 = 'party-of-2' as ServiceId;
const partyOf4 = 'party-of-4' as ServiceId;
const partyOf6 = 'party-of-6' as ServiceId;

const t1 = 't1' as StaffMemberId;
const t2 = 't2' as StaffMemberId;
const t3 = 't3' as StaffMemberId;
const t4 = 't4' as StaffMemberId;
const t5 = 't5' as StaffMemberId;
const t6 = 't6' as StaffMemberId;
const t7 = 't7' as StaffMemberId;
const t8 = 't8' as StaffMemberId;

/**
 * The shared slot where all four 2-tops (t1 to t4) are booked: Tuesday 2026-12-08 19:00 Tokyo
 * (90 minutes plus 15 minute buffer, ends 20:45). A `party-of-2` request at this time can only be
 * offered the 4-tops t5 and t6, so no other seed appointment touches t5 or t6 around it.
 */
export const FULL_TWO_TOP_SLOT = '2026-12-08T19:00';

export const seedAppointments: readonly SeedAppointment[] = [
  {
    serviceSequence: [partyOf2],
    staffAssignments: [t1],
    start: FULL_TWO_TOP_SLOT,
    customer: { name: 'Alex Sample', email: 'alex.sample@example.com' },
    idempotencyKey: 'seed-001',
  },
  {
    serviceSequence: [partyOf2],
    staffAssignments: [t2],
    start: FULL_TWO_TOP_SLOT,
    customer: { name: 'Blake Example', email: 'blake.example@example.com' },
    idempotencyKey: 'seed-002',
  },
  {
    serviceSequence: [partyOf2],
    staffAssignments: [t3],
    start: FULL_TWO_TOP_SLOT,
    customer: { name: 'Casey Demo', email: 'casey.demo@example.com' },
    idempotencyKey: 'seed-003',
  },
  {
    serviceSequence: [partyOf2],
    staffAssignments: [t4],
    start: FULL_TWO_TOP_SLOT,
    customer: { name: 'Drew Fictional', email: 'drew.fictional@example.com' },
    idempotencyKey: 'seed-004',
  },
  {
    serviceSequence: [partyOf4],
    staffAssignments: [t5],
    start: '2026-12-09T12:00',
    customer: { name: 'Emery Placeholder', email: 'emery.placeholder@example.com' },
    idempotencyKey: 'seed-005',
  },
  {
    serviceSequence: [partyOf6],
    staffAssignments: [t7],
    start: '2026-12-09T18:30',
    customer: { name: 'Finley Mock', email: 'finley.mock@example.com' },
    idempotencyKey: 'seed-006',
  },
  {
    serviceSequence: [partyOf6],
    staffAssignments: [t8],
    start: '2026-12-10T12:00',
    customer: { name: 'Gray Pretend', email: 'gray.pretend@example.com' },
    idempotencyKey: 'seed-007',
  },
  {
    serviceSequence: [partyOf4],
    staffAssignments: [t6],
    start: '2026-12-11T19:00',
    customer: { name: 'Harper Test', email: 'harper.test@example.com' },
    idempotencyKey: 'seed-008',
  },
  {
    serviceSequence: [partyOf4],
    staffAssignments: [t7],
    start: '2026-12-12T17:30',
    customer: { name: 'Indigo Sketch', email: 'indigo.sketch@example.com' },
    idempotencyKey: 'seed-009',
  },
];

/**
 * Books every seed appointment through `engine.bookDirect` with the owner credential. Nothing is
 * written to storage directly. The caller must have run `engine.loadConfig` first.
 *
 * Stops at the first rejection and returns it. The returned error keeps the engine's code and
 * carries `details.idempotencyKey` (the failing appointment) and `details.engineCode`.
 */
export async function seedDemo(
  engine: BookingEngine,
  ownerCredential: string,
): Promise<Result<readonly BookDirectResult[], BookingError>> {
  const results: BookDirectResult[] = [];
  for (const appointment of seedAppointments) {
    const result = await engine.bookDirect({
      ownerCredential,
      serviceSequence: appointment.serviceSequence,
      start: appointment.start,
      staffAssignments: appointment.staffAssignments,
      customer: appointment.customer,
      idempotencyKey: appointment.idempotencyKey,
    });
    if (!result.ok) {
      return err({
        code: result.error.code,
        message: `Seed appointment ${appointment.idempotencyKey} was rejected: ${result.error.message}`,
        details: {
          ...result.error.details,
          idempotencyKey: appointment.idempotencyKey,
          engineCode: result.error.code,
        },
      });
    }
    results.push(result.value);
  }
  return ok(results);
}
