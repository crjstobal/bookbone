import { err, ok } from '../errors.js';
import type { BookingError, Result } from '../errors.js';
import type { StoragePort } from '../ports/storage.js';
import { addDays, toZoned } from '../time/index.js';
import type {
  EngineConfig,
  Holiday,
  IanaZone,
  Service,
  ServiceId,
  StaffMember,
  StaffMemberId,
  TimeOffRange,
  WorkingHoursRule,
} from '../types.js';

export const DEFAULT_MAX_CONFIRMATION_ATTEMPTS = 5;

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

type Rec = Record<string, unknown>;

function invalid(
  entity: string,
  field: string,
  message: string,
  extra: Record<string, unknown> = {},
): Result<never, BookingError> {
  return err({
    code: 'VALIDATION_ERROR',
    message: `${entity}.${field}: ${message}`,
    details: { entity, field, ...extra },
  });
}

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= 64;
}

function minutesOf(hhmm: string): number {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Validate a local date through the time/ module (rejects non-calendar dates). */
function checkDate(value: unknown): boolean {
  return typeof value === 'string' && addDays(value, 0).ok;
}

function validateStaff(raw: unknown, index: number): Result<StaffMember, BookingError> {
  if (!isRec(raw)) return invalid('Staff_Member', `staff[${index}]`, 'must be an object.');
  const id = raw.id;
  if (!isId(id)) {
    return invalid('Staff_Member', 'id', 'must be a string of 1 to 64 characters.', {
      index,
      value: id,
    });
  }
  const name = id;
  if (raw.capacity !== 1) {
    return invalid('Staff_Member', 'capacity', 'must be exactly 1.', {
      staffMemberId: name,
      value: raw.capacity,
    });
  }

  const hoursRaw = raw.workingHours ?? [];
  if (!Array.isArray(hoursRaw)) {
    return invalid('Staff_Member', 'workingHours', 'must be an array.', { staffMemberId: name });
  }
  const workingHours: WorkingHoursRule[] = [];
  for (const h of hoursRaw as unknown[]) {
    if (!isRec(h) || !isIntIn(h.dayOfWeek, 0, 6)) {
      return invalid('Staff_Member', 'workingHours.dayOfWeek', 'must be an integer 0 to 6.', {
        staffMemberId: name,
        value: isRec(h) ? h.dayOfWeek : h,
      });
    }
    const day = h.dayOfWeek;
    const { startLocalTime: s, endLocalTime: e } = h;
    for (const [f, v] of [
      ['startLocalTime', s],
      ['endLocalTime', e],
    ] as const) {
      if (typeof v !== 'string' || !HHMM_RE.test(v)) {
        return invalid('Staff_Member', `workingHours.${f}`, 'must be "HH:mm".', {
          staffMemberId: name,
          dayOfWeek: day,
          value: v,
        });
      }
    }
    if (minutesOf(e as string) <= minutesOf(s as string)) {
      return invalid('Staff_Member', 'workingHours', 'end time must be after start time.', {
        staffMemberId: name,
        dayOfWeek: day,
        reason: 'INVALID_INTERVAL',
      });
    }
    workingHours.push({
      dayOfWeek: day as WorkingHoursRule['dayOfWeek'],
      startLocalTime: s as string,
      endLocalTime: e as string,
    });
  }
  // Overlap check per day; touching intervals are allowed.
  for (let day = 0; day < 7; day++) {
    const ofDay = workingHours
      .filter((w) => w.dayOfWeek === day)
      .sort((a, b) => minutesOf(a.startLocalTime) - minutesOf(b.startLocalTime));
    for (let i = 1; i < ofDay.length; i++) {
      const prev = ofDay[i - 1] as WorkingHoursRule;
      const cur = ofDay[i] as WorkingHoursRule;
      if (minutesOf(cur.startLocalTime) < minutesOf(prev.endLocalTime)) {
        return invalid('Staff_Member', 'workingHours', 'intervals overlap on the same day.', {
          staffMemberId: name,
          dayOfWeek: day,
          reason: 'OVERLAPPING_INTERVALS',
        });
      }
    }
  }

  const offRaw = raw.timeOff ?? [];
  if (!Array.isArray(offRaw)) {
    return invalid('Staff_Member', 'timeOff', 'must be an array.', { staffMemberId: name });
  }
  const timeOff: TimeOffRange[] = [];
  for (const t of offRaw as unknown[]) {
    if (!isRec(t) || !checkDate(t.startDate) || !checkDate(t.endDate)) {
      return invalid('Staff_Member', 'timeOff', 'dates must be valid "YYYY-MM-DD" local dates.', {
        staffMemberId: name,
        value: t,
      });
    }
    const { startDate, endDate } = t as { startDate: string; endDate: string };
    if (endDate < startDate) {
      return invalid('Staff_Member', 'timeOff', 'end date is before start date.', {
        staffMemberId: name,
        reason: 'INVALID_INTERVAL',
        startDate,
        endDate,
      });
    }
    timeOff.push({ startDate, endDate });
  }

  return ok({ id: id as StaffMemberId, capacity: 1, workingHours, timeOff });
}

function validateService(
  raw: unknown,
  index: number,
  staffIds: ReadonlySet<string>,
): Result<Service, BookingError> {
  if (!isRec(raw)) return invalid('Service', `services[${index}]`, 'must be an object.');
  const id = raw.id;
  if (!isId(id)) {
    return invalid('Service', 'id', 'must be a string of 1 to 64 characters.', {
      index,
      value: id,
    });
  }
  if (!isIntIn(raw.durationMinutes, 1, 1440)) {
    return invalid('Service', 'durationMinutes', 'must be an integer 1 to 1440.', {
      serviceId: id,
      value: raw.durationMinutes,
    });
  }
  if (!isIntIn(raw.bufferMinutes, 0, 1440)) {
    return invalid('Service', 'bufferMinutes', 'must be an integer 0 to 1440.', {
      serviceId: id,
      value: raw.bufferMinutes,
    });
  }
  const eligible = raw.eligibleStaff;
  if (!Array.isArray(eligible) || eligible.length < 1 || eligible.length > 100) {
    return invalid('Service', 'eligibleStaff', 'must have 1 to 100 entries.', { serviceId: id });
  }
  const seen = new Set<string>();
  for (const s of eligible as unknown[]) {
    if (typeof s !== 'string' || seen.has(s)) {
      return invalid('Service', 'eligibleStaff', 'entries must be unique strings.', {
        serviceId: id,
        value: s,
      });
    }
    seen.add(s);
    if (!staffIds.has(s)) {
      return invalid('Service', 'eligibleStaff', 'references a nonexistent Staff_Member.', {
        serviceId: id,
        staffMemberId: s,
      });
    }
  }
  return ok({
    id: id as ServiceId,
    durationMinutes: raw.durationMinutes,
    bufferMinutes: raw.bufferMinutes,
    eligibleStaff: [...(eligible as StaffMemberId[])],
  });
}

/**
 * Validate a raw configuration without touching storage. Returns the first
 * error, naming the entity and field (Req 1.2, 1.3, 1.6, 5.6, 5.7, 5.9, 6.1,
 * 7.8, 8.12, 8.13, 11.6, 14.10, 20.8).
 */
export function validateConfig(input: unknown): Result<EngineConfig, BookingError> {
  if (!isRec(input)) return invalid('Config', 'config', 'must be an object.');

  const zone = input.businessTimeZone;
  if (
    typeof zone !== 'string' ||
    zone === '' ||
    !toZoned('1970-01-01T00:00:00Z' as never, zone as IanaZone).ok
  ) {
    return err({
      code: 'VALIDATION_ERROR',
      message: `Business_Time_Zone is invalid: received ${JSON.stringify(zone)}.`,
      details: { entity: 'Config', field: 'businessTimeZone', value: zone },
    });
  }

  const staffRaw = input.staff;
  if (!Array.isArray(staffRaw)) return invalid('Config', 'staff', 'must be an array.');
  const staff: StaffMember[] = [];
  const staffIds = new Set<string>();
  for (const [i, s] of (staffRaw as unknown[]).entries()) {
    const r = validateStaff(s, i);
    if (!r.ok) return r;
    if (staffIds.has(r.value.id)) {
      return invalid('Staff_Member', 'id', 'must be unique.', { value: r.value.id });
    }
    staffIds.add(r.value.id);
    staff.push(r.value);
  }

  const servicesRaw = input.services;
  if (!Array.isArray(servicesRaw)) return invalid('Config', 'services', 'must be an array.');
  const services: Service[] = [];
  const serviceIds = new Set<string>();
  for (const [i, s] of (servicesRaw as unknown[]).entries()) {
    const r = validateService(s, i, staffIds);
    if (!r.ok) return r;
    if (serviceIds.has(r.value.id)) {
      return invalid('Service', 'id', 'must be unique.', { serviceId: r.value.id });
    }
    serviceIds.add(r.value.id);
    services.push(r.value);
  }

  const holidaysRaw = input.holidays ?? [];
  if (!Array.isArray(holidaysRaw)) return invalid('Config', 'holidays', 'must be an array.');
  const holidays: Holiday[] = [];
  for (const h of holidaysRaw as unknown[]) {
    if (!isRec(h) || !checkDate(h.date)) {
      return invalid('Holiday', 'date', 'must be a valid "YYYY-MM-DD" local date.', {
        value: isRec(h) ? h.date : h,
      });
    }
    holidays.push({ date: h.date as string });
  }

  if (!isIntIn(input.minimumLeadTimeMinutes, 0, 525600)) {
    return invalid('Config', 'minimumLeadTimeMinutes', 'must be an integer 0 to 525600.', {
      value: input.minimumLeadTimeMinutes,
    });
  }
  if (!isIntIn(input.holdDurationMinutes, 1, 1440)) {
    return invalid('Config', 'holdDurationMinutes', 'must be an integer 1 to 1440.', {
      value: input.holdDurationMinutes,
    });
  }
  const attempts = input.maxConfirmationAttempts ?? DEFAULT_MAX_CONFIRMATION_ATTEMPTS;
  if (!isIntIn(attempts, 1, 100)) {
    return invalid('Config', 'maxConfirmationAttempts', 'must be an integer 1 to 100.', {
      value: input.maxConfirmationAttempts,
    });
  }
  const deadline = input.cancellationDeadlineMinutes;
  if (deadline !== undefined && !isIntIn(deadline, 0, 525600)) {
    return invalid('Config', 'cancellationDeadlineMinutes', 'must be an integer 0 to 525600.', {
      value: deadline,
    });
  }
  if (!isIntIn(input.idempotencyKeyRetentionMinutes, 1, 10080)) {
    return invalid('Config', 'idempotencyKeyRetentionMinutes', 'must be an integer 1 to 10080.', {
      value: input.idempotencyKeyRetentionMinutes,
    });
  }

  return ok({
    businessTimeZone: zone as IanaZone,
    services,
    staff,
    holidays,
    minimumLeadTimeMinutes: input.minimumLeadTimeMinutes,
    holdDurationMinutes: input.holdDurationMinutes,
    maxConfirmationAttempts: attempts,
    ...(deadline === undefined ? {} : { cancellationDeadlineMinutes: deadline }),
    idempotencyKeyRetentionMinutes: input.idempotencyKeyRetentionMinutes,
  });
}

/**
 * Validate the whole configuration, then swap it into storage. On any error
 * nothing is written, so the previous valid configuration stays in effect.
 */
export async function loadConfig(
  storage: Pick<StoragePort, 'putConfig'>,
  input: unknown,
): Promise<Result<EngineConfig, BookingError>> {
  const validated = validateConfig(input);
  if (!validated.ok) return validated;
  await storage.putConfig(validated.value);
  return validated;
}
