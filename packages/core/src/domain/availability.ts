// Availability calculation (Req 2-6, 10.2, 15.8-15.10, 20.5).
// A pure read: only `getConfig`, `listActiveBlocks` and `getHold` are called on storage.
import { err, ok } from '../errors.js';
import type { BookingError, Result } from '../errors.js';
import type { ClockPort } from '../ports/clock.js';
import type { AppointmentBlockClaim, StoragePort } from '../ports/storage.js';
import {
  addDays,
  dayOfWeek,
  epochSeconds,
  expandLocalWindow,
  formatIso,
  toInstant,
  toZoned,
} from '../time/index.js';
import type {
  AppointmentBlock,
  EngineConfig,
  IanaZone,
  Instant,
  Service,
  ServiceId,
  StaffMember,
  StaffMemberId,
} from '../types.js';
import { validateAvailabilityRequest } from './validation.js';

/** Default distance between candidate starts, counted from the start of each Working_Hours interval. */
export const DEFAULT_SLOT_GRANULARITY_MINUTES = 15;

/** One Appointment_Block of a Slot: Duration plus Buffer, with the service it belongs to. */
export interface SlotBlock extends AppointmentBlock {
  readonly serviceId: ServiceId;
}

export interface Slot {
  /** Start of the first service (UTC). */
  readonly start: Instant;
  /** End of the Duration of the last service (UTC), without its trailing Buffer. */
  readonly end: Instant;
  readonly businessTimeZone: IanaZone;
  /** Staff member of the first service. */
  readonly staffMemberId: StaffMemberId;
  /** One block per service, in sequence order; each block end includes that service's Buffer. */
  readonly blocks: readonly SlotBlock[];
}

export interface AvailabilityDeps {
  readonly storage: Pick<StoragePort, 'getConfig' | 'listActiveBlocks' | 'getHold'>;
  readonly clock: ClockPort;
  /** Minutes between candidate starts. Integer 1-1440. Default 15. */
  readonly slotGranularityMinutes?: number;
}

interface Window {
  readonly start: number;
  readonly end: number;
  readonly date: string;
}

interface Block {
  readonly start: number;
  readonly end: number;
}

function validation(message: string, details: Record<string, unknown>): Result<never> {
  return err({ code: 'VALIDATION_ERROR', message, details } satisfies BookingError);
}

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new AbortWith(r.error);
  return r.value;
}

class AbortWith extends Error {
  constructor(readonly error: BookingError) {
    super(error.message);
  }
}

/**
 * Return the Slots for a Service or Service_Sequence over an inclusive range of
 * local dates in the Business_Time_Zone. Never writes to storage.
 *
 * Staff filter: when given, that staff member must be eligible for every service
 * of the sequence and is the only one considered (Req 2.5, 2.10).
 * Sequences (Req 4.3, 4.5): each start yields the first-fit assignment (lowest staff id
 * per service) plus one slot for every staff member who can attend the whole sequence.
 * A single service yields one slot per available staff member.
 */
export async function getAvailability(
  deps: AvailabilityDeps,
  input: unknown,
): Promise<Result<readonly Slot[]>> {
  try {
    return await compute(deps, input);
  } catch (e) {
    if (e instanceof AbortWith) return err(e.error);
    throw e;
  }
}

async function compute(deps: AvailabilityDeps, input: unknown): Promise<Result<readonly Slot[]>> {
  const req = validateAvailabilityRequest(input);
  if (!req.ok) return req;

  const granularity = deps.slotGranularityMinutes ?? DEFAULT_SLOT_GRANULARITY_MINUTES;
  if (!Number.isInteger(granularity) || granularity < 1 || granularity > 1440) {
    return validation('Slot granularity must be an integer from 1 to 1440 minutes.', {
      field: 'slotGranularityMinutes',
      value: granularity,
    });
  }

  const config = await deps.storage.getConfig();
  if (!config) {
    return validation('No configuration is loaded.', { reason: 'CONFIG_NOT_LOADED' });
  }

  // Services, in sequence order (Req 2.6, 3.6, 4.6).
  const services: Service[] = [];
  for (const id of req.value.serviceSequence) {
    const svc = config.services.find((s) => s.id === id);
    if (!svc) {
      return validation('Service does not exist.', {
        field: 'serviceSequence',
        serviceId: id,
        reason: 'SERVICE_NOT_FOUND',
      });
    }
    if (!Number.isInteger(svc.bufferMinutes) || svc.bufferMinutes < 0 || svc.bufferMinutes > 1440) {
      return validation('Service Buffer is not valid.', {
        field: 'bufferMinutes',
        serviceId: id,
        value: svc.bufferMinutes,
      });
    }
    if (
      !Number.isInteger(svc.durationMinutes) ||
      svc.durationMinutes < 1 ||
      svc.durationMinutes > 1440
    ) {
      return validation('Service Duration is not valid.', {
        field: 'durationMinutes',
        serviceId: id,
        value: svc.durationMinutes,
      });
    }
    services.push(svc);
  }

  const filter = req.value.staffMemberId;
  if (filter !== undefined) {
    const eligibleForAll = services.every((s) => s.eligibleStaff.includes(filter));
    if (!eligibleForAll) {
      return validation('Staff member is not eligible for the requested service.', {
        field: 'staffMemberId',
        staffMemberId: filter,
        reason: 'STAFF_NOT_ELIGIBLE',
      });
    }
  }

  // Resolve local-time bounds through time/ first; reject on gap or overlap (Req 20.5).
  const zone = config.businessTimeZone;
  const lo = epochSeconds(unwrap(toInstant(`${req.value.startDate}T00:00`, zone, 'startDate')));
  const nextDay = unwrap(addDays(req.value.endDate, 1));
  const hi = epochSeconds(unwrap(toInstant(`${nextDay}T00:00`, zone, 'endDate')));

  // One clock reading for the whole call (Req 6.3, 10.2, 17).
  let now: number;
  try {
    now = epochSeconds(await deps.clock.now());
  } catch {
    return validation('Clock is unavailable.', { cause: 'clock_failure' });
  }
  const earliestStart = now + config.minimumLeadTimeMinutes * 60;

  const staffById = new Map<StaffMemberId, StaffMember>(config.staff.map((s) => [s.id, s]));
  const holidays = new Set(config.holidays.map((h) => h.date));
  const eligibleOf = (svc: Service): StaffMemberId[] =>
    [...svc.eligibleStaff]
      .filter((id) => staffById.has(id) && (filter === undefined || id === filter))
      .sort();

  const first = services[0] as Service;
  const chainSeconds = services.reduce((n, s) => n + (s.durationMinutes + s.bufferMinutes) * 60, 0);
  const offsets: number[] = [];
  {
    let acc = 0;
    for (const s of services) {
      offsets.push(acc);
      acc += (s.durationMinutes + s.bufferMinutes) * 60;
    }
  }

  // Active blocks per staff, with expired holds treated as released (Req 10.2).
  const involved = new Set<StaffMemberId>(services.flatMap(eligibleOf));
  const blocksByStaff = new Map<StaffMemberId, Block[]>();
  const holdActive = new Map<string, boolean>();
  const isActive = async (b: AppointmentBlockClaim): Promise<boolean> => {
    const id = b.holdOrBookingId as string;
    let active = holdActive.get(id);
    if (active === undefined) {
      const hold = await deps.storage.getHold(b.holdOrBookingId as never);
      if (!hold) active = true;
      else if (hold.status === 'held') active = epochSeconds(hold.expiresAt) > now;
      else active = hold.status === 'confirmed';
      holdActive.set(id, active);
    }
    return active;
  };
  const queryWindow = { start: formatIso(lo), end: formatIso(hi + chainSeconds) };
  for (const staffId of involved) {
    const raw = await deps.storage.listActiveBlocks(staffId, queryWindow);
    const kept: Block[] = [];
    for (const b of raw) {
      if (await isActive(b)) kept.push({ start: epochSeconds(b.start), end: epochSeconds(b.end) });
    }
    blocksByStaff.set(staffId, kept);
  }

  // Working_Hours windows per staff and local date, expanded lazily through time/ (Req 5.1).
  const windowCache = new Map<string, Window[]>();
  const windowsFor = (staffId: StaffMemberId, date: string): Window[] => {
    const key = `${staffId}|${date}`;
    let w = windowCache.get(key);
    if (w) return w;
    w = [];
    const staff = staffById.get(staffId);
    if (staff) {
      const dow = unwrap(dayOfWeek(date));
      for (const rule of staff.workingHours) {
        if (rule.dayOfWeek !== dow) continue;
        const win = unwrap(expandLocalWindow(date, rule.startLocalTime, rule.endLocalTime, zone));
        if (win) w.push({ start: epochSeconds(win.start), end: epochSeconds(win.end), date });
      }
      w.sort((a, b) => a.start - b.start);
    }
    windowCache.set(key, w);
    return w;
  };

  const dateCache = new Map<number, string>();
  const dateOf = (s: number): string => {
    let d = dateCache.get(s);
    if (d === undefined) {
      d = unwrap(toZoned(formatIso(s), zone)).date;
      dateCache.set(s, d);
    }
    return d;
  };

  const blockedByDate = (staff: StaffMember, date: string): boolean =>
    holidays.has(date) || staff.timeOff.some((t) => t.startDate <= date && date <= t.endDate);

  /** Working_Hours containment, Time_Off, Holiday and overlap for one service (Req 3.4, 5.2-5.5). */
  const feasible = (staffId: StaffMemberId, s: number, svc: Service): boolean => {
    const staff = staffById.get(staffId);
    if (!staff) return false;
    const end = s + svc.durationMinutes * 60;
    const win = windowsFor(staffId, dateOf(s)).find((w) => w.start <= s && end <= w.end);
    if (!win || blockedByDate(staff, win.date)) return false;
    const blockEnd = end + svc.bufferMinutes * 60;
    return !(blocksByStaff.get(staffId) ?? []).some((b) => b.start < blockEnd && s < b.end);
  };

  // Candidate starts of the first service.
  const step = granularity * 60;
  const starts = new Set<number>();
  const firstEligible = eligibleOf(first);
  for (let date = req.value.startDate; date <= req.value.endDate; date = unwrap(addDays(date, 1))) {
    for (const staffId of firstEligible) {
      for (const w of windowsFor(staffId, date)) {
        for (let s = w.start; s + first.durationMinutes * 60 <= w.end; s += step) {
          if (s >= lo && s < hi && s >= earliestStart) starts.add(s);
        }
      }
    }
  }

  const slots: Slot[] = [];
  const eligible = services.map(eligibleOf);
  for (const s0 of [...starts].sort((a, b) => a - b)) {
    const options = services.map((svc, i) =>
      (eligible[i] as StaffMemberId[]).filter((id) =>
        feasible(id, s0 + (offsets[i] as number), svc),
      ),
    );
    if (options.some((o) => o.length === 0)) continue;

    const assignments: StaffMemberId[][] = [];
    if (services.length === 1) {
      for (const id of options[0] as StaffMemberId[]) assignments.push([id]);
    } else {
      assignments.push(options.map((o) => o[0] as StaffMemberId));
      for (const id of options[0] as StaffMemberId[]) {
        if (options.every((o) => o.includes(id))) assignments.push(services.map(() => id));
      }
    }
    const seen = new Set<string>();
    for (const assign of assignments) {
      const key = assign.join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      slots.push(buildSlot(services, assign, offsets, s0, config));
    }
  }
  return ok(slots);
}

function buildSlot(
  services: readonly Service[],
  assign: readonly StaffMemberId[],
  offsets: readonly number[],
  s0: number,
  config: EngineConfig,
): Slot {
  const blocks: SlotBlock[] = services.map((svc, i) => {
    const start = s0 + (offsets[i] as number);
    return {
      serviceId: svc.id,
      staffMemberId: assign[i] as StaffMemberId,
      start: formatIso(start),
      end: formatIso(start + (svc.durationMinutes + svc.bufferMinutes) * 60),
    };
  });
  const last = services[services.length - 1] as Service;
  return {
    start: formatIso(s0),
    end: formatIso(s0 + (offsets[offsets.length - 1] as number) + last.durationMinutes * 60),
    businessTimeZone: config.businessTimeZone,
    staffMemberId: assign[0] as StaffMemberId,
    blocks,
  };
}
