// Test-owned Config_Module for the DST tests: Europe/Madrid, one staff member who works every day
// around the clock, so the local night of a clock change is inside working hours.
import type {
  EngineConfig,
  IanaZone,
  ServiceId,
  StaffMemberId,
  WorkingHoursRule,
} from '@bookbone/core';

const cut = 'cut' as ServiceId;
const sam = 'sam' as StaffMemberId;

const days: readonly WorkingHoursRule['dayOfWeek'][] = [0, 1, 2, 3, 4, 5, 6];

export const engineConfig: EngineConfig = {
  businessTimeZone: 'Europe/Madrid' as IanaZone,
  services: [{ id: cut, durationMinutes: 30, bufferMinutes: 0, eligibleStaff: [sam] }],
  staff: [
    {
      id: sam,
      capacity: 1,
      workingHours: days.map((dayOfWeek) => ({
        dayOfWeek,
        startLocalTime: '00:00',
        endLocalTime: '23:59',
      })),
      timeOff: [],
    },
  ],
  holidays: [],
  minimumLeadTimeMinutes: 0,
  holdDurationMinutes: 15,
  maxConfirmationAttempts: 5,
  cancellationDeadlineMinutes: 0,
  idempotencyKeyRetentionMinutes: 1440,
};
