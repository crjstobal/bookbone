import type {
  EngineConfig,
  IanaZone,
  ServiceId,
  StaffMemberId,
  WorkingHoursRule,
} from '@bookbone/core';

/**
 * Barbershop configuration: plain data only, no functions and no engine calls.
 * Display data (names, prices, branding) lives in `presentation.ts` and is re-exported
 * below as siblings of `engineConfig`. Never nest it inside `engineConfig`, because
 * `loadConfig` silently drops fields it does not know.
 */

export { branding, catalogPresentation } from './presentation.js';

export const businessName = 'Barbería Sombra';

/** The booking model this example demonstrates (product.md, model 1). */
export const bookingModel = 'services' as const;

const mens = 'mens-cut' as ServiceId;
const beard = 'beard-trim' as ServiceId;
const color = 'color' as ServiceId;
const marco = 'marco' as StaffMemberId;
const lucia = 'lucia' as StaffMemberId;
const diego = 'diego' as StaffMemberId;

type DayOfWeek = WorkingHoursRule['dayOfWeek'];

// dayOfWeek: 0 = Sunday, 1 = Monday. The shop is closed on both.
const marcoDays: readonly DayOfWeek[] = [2, 3, 4, 5, 6];
const luciaDays: readonly DayOfWeek[] = [2, 3, 4, 5];
const diegoDays: readonly DayOfWeek[] = [3, 4, 5, 6];

export const engineConfig: EngineConfig = {
  businessTimeZone: 'Europe/Madrid' as IanaZone,
  services: [
    {
      id: mens,
      durationMinutes: 15,
      bufferMinutes: 5,
      eligibleStaff: [marco, lucia, diego],
    },
    {
      id: beard,
      durationMinutes: 15,
      bufferMinutes: 5,
      eligibleStaff: [marco, lucia],
    },
    {
      id: color,
      durationMinutes: 60,
      bufferMinutes: 10,
      eligibleStaff: [lucia, diego],
    },
  ],
  staff: [
    {
      id: marco,
      capacity: 1,
      // Split shift on each working day.
      workingHours: marcoDays.flatMap((dayOfWeek) => [
        { dayOfWeek, startLocalTime: '09:30', endLocalTime: '13:30' },
        { dayOfWeek, startLocalTime: '16:00', endLocalTime: '20:00' },
      ]),
      timeOff: [{ startDate: '2026-12-24', endDate: '2026-12-26' }],
    },
    {
      id: lucia,
      capacity: 1,
      workingHours: luciaDays.map((dayOfWeek) => ({
        dayOfWeek,
        startLocalTime: '10:00',
        endLocalTime: '18:00',
      })),
      timeOff: [],
    },
    {
      id: diego,
      capacity: 1,
      workingHours: diegoDays.map((dayOfWeek) => ({
        dayOfWeek,
        startLocalTime: '11:00',
        endLocalTime: '19:00',
      })),
      timeOff: [],
    },
  ],
  // All four fall on days the shop would otherwise be open (Tue, Fri, Fri, Tue).
  holidays: [
    { date: '2026-01-06' },
    { date: '2026-05-01' },
    { date: '2026-05-15' },
    { date: '2026-12-08' },
  ],
  minimumLeadTimeMinutes: 60,
  holdDurationMinutes: 15,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 120,
  idempotencyKeyRetentionMinutes: 1440,
};
