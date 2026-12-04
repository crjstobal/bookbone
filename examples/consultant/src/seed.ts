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
 * One confirmed appointment created at demo start.
 *
 * Every `start` is a local wall-clock time in `America/Los_Angeles` ("YYYY-MM-DDTHH:mm"). All of
 * them fall on a weekday after the default Fixed_Clock instant (2026-12-07T09:00:00Z, Monday 01:00
 * in Los Angeles) plus the 240 minute minimum lead time, on a 15 minute boundary, inside the
 * consultant's working hours (09:00-12:00 and 13:00-17:00, buffer included), outside the 2026-12-25
 * holiday and tom's 2026-12-14 to 2026-12-15 time off, and far from the 2026-03-08 and 2026-11-01
 * clock changes.
 */
export interface SeedAppointment {
  readonly serviceSequence: readonly ServiceId[];
  /** One staff member per service, same order as `serviceSequence`. */
  readonly staffAssignments: readonly StaffMemberId[];
  readonly start: string;
  /** Fictional customer. Emails use the reserved domain example.com only. */
  readonly customer: Customer;
  /** Fixed per appointment so that seeding twice leaves one booking each. */
  readonly idempotencyKey: string;
}

const introCall = 'intro-call' as ServiceId;
const strategySession = 'strategy-session' as ServiceId;
const workshop = 'workshop' as ServiceId;
const priya = 'priya' as StaffMemberId;
const tom = 'tom' as StaffMemberId;

export const seedAppointments: readonly SeedAppointment[] = [
  {
    serviceSequence: [introCall],
    staffAssignments: [priya],
    start: '2026-12-08T10:00',
    customer: { name: 'Alex Sample', email: 'alex.sample@example.com' },
    idempotencyKey: 'seed-001',
  },
  {
    serviceSequence: [strategySession],
    staffAssignments: [priya],
    start: '2026-12-08T14:00',
    customer: { name: 'Blake Example', email: 'blake.example@example.com' },
    idempotencyKey: 'seed-002',
  },
  {
    serviceSequence: [workshop],
    staffAssignments: [tom],
    start: '2026-12-09T09:30',
    customer: { name: 'Casey Demo', email: 'casey.demo@example.com' },
    idempotencyKey: 'seed-003',
  },
  {
    serviceSequence: [introCall],
    staffAssignments: [tom],
    start: '2026-12-10T13:30',
    customer: { name: 'Drew Fictional', email: 'drew.fictional@example.com' },
    idempotencyKey: 'seed-004',
  },
  {
    serviceSequence: [strategySession],
    staffAssignments: [priya],
    start: '2026-12-11T10:00',
    customer: { name: 'Emery Placeholder', email: 'emery.placeholder@example.com' },
    idempotencyKey: 'seed-005',
  },
  {
    serviceSequence: [workshop],
    staffAssignments: [tom],
    start: '2026-12-11T13:00',
    customer: { name: 'Finley Mock', email: 'finley.mock@example.com' },
    idempotencyKey: 'seed-006',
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
