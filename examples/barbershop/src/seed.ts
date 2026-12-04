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
 * Every `start` is a local wall-clock time in `Europe/Madrid` ("YYYY-MM-DDTHH:mm"). All of them
 * fall after the default Fixed_Clock instant (2026-12-07T09:00:00Z) plus the 60 minute minimum
 * lead time, on a 15 minute slot boundary inside the staff member's working hours, on dates that
 * are open (not the 2026-12-08 holiday) and far from the 2026-03-29 and 2026-10-25 clock changes.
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

const mensCut = 'mens-cut' as ServiceId;
const beardTrim = 'beard-trim' as ServiceId;
const color = 'color' as ServiceId;
const marco = 'marco' as StaffMemberId;
const lucia = 'lucia' as StaffMemberId;
const diego = 'diego' as StaffMemberId;

export const seedAppointments: readonly SeedAppointment[] = [
  {
    serviceSequence: [mensCut],
    staffAssignments: [marco],
    start: '2026-12-09T10:00',
    customer: { name: 'Ana Prueba', email: 'ana.prueba@example.com' },
    idempotencyKey: 'seed-001',
  },
  {
    serviceSequence: [color],
    staffAssignments: [lucia],
    start: '2026-12-09T11:00',
    customer: { name: 'Berta Ejemplo', email: 'berta.ejemplo@example.com' },
    idempotencyKey: 'seed-002',
  },
  {
    serviceSequence: [beardTrim],
    staffAssignments: [lucia],
    start: '2026-12-10T10:30',
    customer: { name: 'Carlos Muestra', email: 'carlos.muestra@example.com' },
    idempotencyKey: 'seed-003',
  },
  {
    serviceSequence: [mensCut],
    staffAssignments: [diego],
    start: '2026-12-10T12:00',
    customer: { name: 'Dani Demo', email: 'dani.demo@example.com' },
    idempotencyKey: 'seed-004',
  },
  {
    serviceSequence: [color],
    staffAssignments: [diego],
    start: '2026-12-11T14:00',
    customer: { name: 'Elena Ficticia', email: 'elena.ficticia@example.com' },
    idempotencyKey: 'seed-005',
  },
  {
    serviceSequence: [mensCut, beardTrim],
    staffAssignments: [marco, marco],
    start: '2026-12-11T17:00',
    customer: { name: 'Fran Simulado', email: 'fran.simulado@example.com' },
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
