import type {
  EngineConfig,
  IanaZone,
  ServiceId,
  StaffMemberId,
  WorkingHoursRule,
} from '@bookbone/core';

/**
 * Restaurant configuration: plain data only, no functions and no engine calls.
 * Each table is a staff entry with capacity 1; each party size is a service.
 * Display data (names, seats, branding) lives in `presentation.ts` and is re-exported
 * below as siblings of `engineConfig`. Never nest it inside `engineConfig`, because
 * `loadConfig` silently drops fields it does not know.
 */

export { branding, catalogPresentation } from './presentation.js';

export const businessName = 'Nori Dining';

/** The booking model this example demonstrates (product.md, model 3). */
export const bookingModel = 'tables' as const;

const partyOf2 = 'party-of-2' as ServiceId;
const partyOf4 = 'party-of-4' as ServiceId;
const partyOf6 = 'party-of-6' as ServiceId;

const tableIds = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'] as StaffMemberId[];
const table = (id: string): StaffMemberId => id as StaffMemberId;

type DayOfWeek = WorkingHoursRule['dayOfWeek'];

// dayOfWeek: 0 = Sunday, 1 = Monday. Closed on Monday, open Tuesday to Sunday.
const openDays: readonly DayOfWeek[] = [2, 3, 4, 5, 6, 0];

/** Lunch and dinner service on every open day. */
const servicePeriods = openDays.flatMap((dayOfWeek) => [
  { dayOfWeek, startLocalTime: '11:30', endLocalTime: '14:30' },
  { dayOfWeek, startLocalTime: '17:30', endLocalTime: '22:00' },
]);

export const engineConfig: EngineConfig = {
  businessTimeZone: 'Asia/Tokyo' as IanaZone,
  services: [
    {
      id: partyOf2,
      durationMinutes: 90,
      bufferMinutes: 15,
      eligibleStaff: ['t1', 't2', 't3', 't4', 't5', 't6'].map(table),
    },
    {
      id: partyOf4,
      durationMinutes: 105,
      bufferMinutes: 15,
      eligibleStaff: ['t5', 't6', 't7'].map(table),
    },
    {
      id: partyOf6,
      durationMinutes: 120,
      bufferMinutes: 15,
      eligibleStaff: ['t7', 't8'].map(table),
    },
  ],
  staff: tableIds.map((id) => ({
    id,
    capacity: 1,
    workingHours: servicePeriods,
    timeOff: [],
  })),
  holidays: [{ date: '2026-12-31' }],
  minimumLeadTimeMinutes: 120,
  holdDurationMinutes: 15,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 240,
  idempotencyKeyRetentionMinutes: 1440,
};
