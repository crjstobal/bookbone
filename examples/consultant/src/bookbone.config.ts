import type {
  EngineConfig,
  IanaZone,
  ServiceId,
  StaffMemberId,
  WorkingHoursRule,
} from '@bookbone/core';

/**
 * Consultant configuration: plain data only, no functions and no engine calls.
 * Display data (names, prices, branding) lives in `presentation.ts` and is re-exported
 * below as siblings of `engineConfig`. Never nest it inside `engineConfig`, because
 * `loadConfig` silently drops fields it does not know.
 */

export { branding, catalogPresentation } from './presentation.js';

export const businessName = 'Atlas Strategy Studio';

/** The booking model this example demonstrates (product.md, model 1). */
export const bookingModel = 'services' as const;

const introCall = 'intro-call' as ServiceId;
const strategySession = 'strategy-session' as ServiceId;
const workshop = 'workshop' as ServiceId;
const priya = 'priya' as StaffMemberId;
const tom = 'tom' as StaffMemberId;

type DayOfWeek = WorkingHoursRule['dayOfWeek'];

// dayOfWeek: 0 = Sunday, 1 = Monday. Both consultants work Monday to Friday.
const weekdays: readonly DayOfWeek[] = [1, 2, 3, 4, 5];

/** Morning and afternoon intervals with a lunch gap from 12:00 to 13:00. */
const workingDays = weekdays.flatMap((dayOfWeek) => [
  { dayOfWeek, startLocalTime: '09:00', endLocalTime: '12:00' },
  { dayOfWeek, startLocalTime: '13:00', endLocalTime: '17:00' },
]);

export const engineConfig: EngineConfig = {
  businessTimeZone: 'America/Los_Angeles' as IanaZone,
  services: [
    {
      id: introCall,
      durationMinutes: 30,
      bufferMinutes: 0,
      eligibleStaff: [priya, tom],
    },
    {
      id: strategySession,
      durationMinutes: 60,
      bufferMinutes: 15,
      eligibleStaff: [priya],
    },
    {
      id: workshop,
      durationMinutes: 90,
      bufferMinutes: 15,
      eligibleStaff: [tom],
    },
  ],
  staff: [
    {
      id: priya,
      capacity: 1,
      workingHours: workingDays,
      timeOff: [],
    },
    {
      id: tom,
      capacity: 1,
      workingHours: workingDays,
      timeOff: [{ startDate: '2026-12-14', endDate: '2026-12-15' }],
    },
  ],
  holidays: [{ date: '2026-12-25' }],
  minimumLeadTimeMinutes: 240,
  holdDurationMinutes: 20,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 1440,
  idempotencyKeyRetentionMinutes: 1440,
};
