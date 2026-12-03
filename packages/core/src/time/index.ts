// The ONLY module in packages/core that imports `temporal-polyfill` (ADR 0011, Req 15.11).
import { Temporal } from 'temporal-polyfill';
import { err, ok } from '../errors.js';
import type { BookingError, Result } from '../errors.js';
import type { IanaZone, Instant } from '../types.js';

/** A local date-time with no offset: "YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss". */
export type LocalDateTime = string;

export interface LocalParts {
  /** "YYYY-MM-DD" */
  readonly date: string;
  /** "HH:mm:ss" */
  readonly time: string;
  /** "YYYY-MM-DDTHH:mm:ss" */
  readonly dateTime: string;
  /** Offset in effect at that instant, e.g. "+02:00". */
  readonly offset: string;
}

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const LOCAL_DT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/;
const LOCAL_DT_OFFSET_RE = /^(.+?)(Z|[+-]\d{2}:\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function validation(
  message: string,
  details: Record<string, unknown> = {},
): Result<never, BookingError> {
  return err({ code: 'VALIDATION_ERROR', message, details });
}

function zoneOf(zone: IanaZone): Result<string> {
  try {
    // Throws RangeError for an unknown time zone.
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
    return ok(zone);
  } catch (e) {
    if (e instanceof RangeError) {
      return validation('Time zone is not a valid IANA name.', { field: 'timeZone', value: zone });
    }
    throw e;
  }
}

/** Format epoch seconds as a UTC ISO 8601 instant with 1-second precision. */
export function formatIso(epochSeconds: number): Instant {
  return Temporal.Instant.fromEpochMilliseconds(Math.floor(epochSeconds) * 1000).toString({
    smallestUnit: 'second',
  }) as Instant;
}

/**
 * Parse an ISO 8601 instant that carries an explicit offset (`Z` or `±HH:mm`).
 * Returns the canonical UTC form, truncated to whole seconds.
 */
export function parseIso(value: string, field = 'instant'): Result<Instant> {
  if (typeof value !== 'string' || !INSTANT_RE.test(value)) {
    return validation('Instant must be ISO 8601 with an explicit UTC offset.', {
      field,
      value,
      reason: 'INVALID_INSTANT_FORMAT',
    });
  }
  try {
    const epochSeconds = Math.floor(Temporal.Instant.from(value).epochMilliseconds / 1000);
    return ok(formatIso(epochSeconds));
  } catch (e) {
    if (e instanceof RangeError) {
      return validation('Instant must be ISO 8601 with an explicit UTC offset.', {
        field,
        value,
        reason: 'INVALID_INSTANT_FORMAT',
      });
    }
    throw e;
  }
}

/** Epoch seconds of a canonical instant. */
export function epochSeconds(instant: Instant): number {
  return Math.floor(Temporal.Instant.from(instant).epochMilliseconds / 1000);
}

/** Real elapsed seconds between two instants (Req 15.8, 15.10). */
export function elapsedSeconds(from: Instant, to: Instant): number {
  return epochSeconds(to) - epochSeconds(from);
}

/** Add real seconds to an instant (never local-clock arithmetic). */
export function addSeconds(instant: Instant, seconds: number): Instant {
  return formatIso(epochSeconds(instant) + seconds);
}

/** Convert an instant to local parts in a zone. */
export function toZoned(instant: Instant, zone: IanaZone, field = 'instant'): Result<LocalParts> {
  const z = zoneOf(zone);
  if (!z.ok) return z;
  const parsed = parseIso(instant, field);
  if (!parsed.ok) return parsed;
  const zdt = Temporal.Instant.from(parsed.value).toZonedDateTimeISO(zone);
  const dateTime = zdt.toPlainDateTime().toString({ smallestUnit: 'second' });
  const [date = '', time = ''] = dateTime.split('T');
  return ok({ date, time, dateTime, offset: zdt.offset });
}

function parsePlain(local: string, field: string): Result<Temporal.PlainDateTime> {
  const m = LOCAL_DT_RE.exec(local);
  if (!m) {
    return validation('Local date-time must be "YYYY-MM-DDTHH:mm[:ss]".', { field, value: local });
  }
  try {
    return ok(
      Temporal.PlainDateTime.from(`${m[1]}T${m[2]}:${m[3] ?? '00'}`, { overflow: 'reject' }),
    );
  } catch (e) {
    if (e instanceof RangeError) {
      return validation('Local date-time is not a valid calendar date-time.', {
        field,
        value: local,
      });
    }
    throw e;
  }
}

// Candidate instants of a local time, derived from the 'earlier' and 'later' disambiguations.
function candidates(pdt: Temporal.PlainDateTime, zone: IanaZone): Temporal.ZonedDateTime[] {
  const earlier = pdt.toZonedDateTime(zone, { disambiguation: 'earlier' });
  const later = pdt.toZonedDateTime(zone, { disambiguation: 'later' });
  if (earlier.epochMilliseconds === later.epochMilliseconds) return [earlier];
  return [earlier, later];
}

function isGap(pdt: Temporal.PlainDateTime, zone: IanaZone): boolean {
  const zdt = pdt.toZonedDateTime(zone, { disambiguation: 'compatible' });
  return Temporal.PlainDateTime.compare(zdt.toPlainDateTime(), pdt) !== 0;
}

/**
 * The valid offsets (earlier instant first) of an ambiguous local time, e.g.
 * ["+02:00", "+01:00"]. Returns [] when the local time is not ambiguous.
 */
export function ambiguousOffsets(local: LocalDateTime, zone: IanaZone): Result<string[]> {
  const z = zoneOf(zone);
  if (!z.ok) return z;
  const pdt = parsePlain(local, 'localDateTime');
  if (!pdt.ok) return pdt;
  if (isGap(pdt.value, zone)) return ok([]);
  const c = candidates(pdt.value, zone);
  return ok(c.length === 2 ? c.map((x) => x.offset) : []);
}

export function isNonexistentLocal(local: LocalDateTime, zone: IanaZone): Result<boolean> {
  const z = zoneOf(zone);
  if (!z.ok) return z;
  const pdt = parsePlain(local, 'localDateTime');
  if (!pdt.ok) return pdt;
  return ok(isGap(pdt.value, zone));
}

export function isAmbiguousLocal(local: LocalDateTime, zone: IanaZone): Result<boolean> {
  const offsets = ambiguousOffsets(local, zone);
  return offsets.ok ? ok(offsets.value.length === 2) : offsets;
}

/**
 * Convert a local date-time (optionally with an explicit offset) to a UTC instant.
 * Uses `disambiguation: 'reject'`; never guesses (Req 15.6, 15.7, 20.1-20.4).
 */
export function toInstant(value: string, zone: IanaZone, field = 'localDateTime'): Result<Instant> {
  const z = zoneOf(zone);
  if (!z.ok) return z;

  let local = value;
  let offset: string | undefined;
  if (!LOCAL_DT_RE.test(value)) {
    const m = LOCAL_DT_OFFSET_RE.exec(value);
    if (m && LOCAL_DT_RE.test(m[1] ?? '')) {
      local = m[1] as string;
      offset = m[2] === 'Z' ? '+00:00' : m[2];
    }
  }
  const pdt = parsePlain(local, field);
  if (!pdt.ok) return pdt;

  try {
    const zdt = Temporal.ZonedDateTime.from(
      {
        timeZone: zone,
        year: pdt.value.year,
        month: pdt.value.month,
        day: pdt.value.day,
        hour: pdt.value.hour,
        minute: pdt.value.minute,
        second: pdt.value.second,
        ...(offset === undefined ? {} : { offset }),
      },
      { disambiguation: 'reject', offset: 'reject', overflow: 'reject' },
    );
    return ok(formatIso(Math.floor(zdt.epochMilliseconds / 1000)));
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }

  // The library rejected the input; classify why.
  if (isGap(pdt.value, zone)) {
    return err({
      code: 'LOCAL_TIME_NONEXISTENT',
      message: 'Local time does not exist because of a clock change.',
      details: { field, value },
    });
  }
  const c = candidates(pdt.value, zone);
  const offsets = c.map((x) => x.offset);
  if (offset === undefined) {
    return err({
      code: 'LOCAL_TIME_AMBIGUOUS',
      message: 'Local time occurs twice because of a clock change.',
      details: { field, value, offsets },
    });
  }
  return err({
    code: 'VALIDATION_ERROR',
    message: 'Offset is not valid for that local time in the time zone.',
    details: { field, value, offset, validOffsets: offsets },
  });
}

/**
 * Resolve a local date-time to an instant with an explicit, caller-chosen
 * disambiguation. Only for rule expansion where the policy is defined by the
 * spec (see expandLocalWindow); request inputs must use toInstant.
 */
function resolve(pdt: Temporal.PlainDateTime, zone: IanaZone, mode: 'earlier' | 'later'): Instant {
  const zdt = pdt.toZonedDateTime(zone, { disambiguation: mode });
  return formatIso(Math.floor(zdt.epochMilliseconds / 1000));
}

/**
 * Expand a local date and "HH:mm" start/end rule into real UTC instants (Req 15.9).
 * - Start in a gap moves to the first real instant after the gap; end in a gap
 *   moves to the last real instant before it, so nothing starts/ends at a
 *   nonexistent local time.
 * - Start in a repeated hour uses its first occurrence; end uses its last, so the
 *   repeated hour is covered once as a single continuous real interval.
 * Returns null when the window is empty after expansion.
 */
export function expandLocalWindow(
  date: string,
  startLocalTime: string,
  endLocalTime: string,
  zone: IanaZone,
): Result<{ start: Instant; end: Instant } | null> {
  const z = zoneOf(zone);
  if (!z.ok) return z;
  if (!DATE_RE.test(date))
    return validation('Date must be "YYYY-MM-DD".', { field: 'date', value: date });
  for (const [field, v] of [
    ['startLocalTime', startLocalTime],
    ['endLocalTime', endLocalTime],
  ] as const) {
    if (!HHMM_RE.test(v)) return validation('Time must be "HH:mm".', { field, value: v });
  }
  const s = parsePlain(`${date}T${startLocalTime}`, 'startLocalTime');
  if (!s.ok) return s;
  const e = parsePlain(`${date}T${endLocalTime}`, 'endLocalTime');
  if (!e.ok) return e;
  const start = resolve(s.value, zone, isGap(s.value, zone) ? 'later' : 'earlier');
  const end = resolve(e.value, zone, isGap(e.value, zone) ? 'earlier' : 'later');
  return ok(epochSeconds(end) > epochSeconds(start) ? { start, end } : null);
}

/** Add whole days to a "YYYY-MM-DD" local date. */
export function addDays(date: string, days: number): Result<string> {
  if (!DATE_RE.test(date))
    return validation('Date must be "YYYY-MM-DD".', { field: 'date', value: date });
  try {
    return ok(Temporal.PlainDate.from(date, { overflow: 'reject' }).add({ days }).toString());
  } catch (e) {
    if (e instanceof RangeError)
      return validation('Date is not valid.', { field: 'date', value: date });
    throw e;
  }
}

/** Day of week of a local date: 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(date: string): Result<0 | 1 | 2 | 3 | 4 | 5 | 6> {
  if (!DATE_RE.test(date))
    return validation('Date must be "YYYY-MM-DD".', { field: 'date', value: date });
  try {
    const d = Temporal.PlainDate.from(date, { overflow: 'reject' }).dayOfWeek; // 1=Mon..7=Sun
    return ok((d % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6);
  } catch (e) {
    if (e instanceof RangeError)
      return validation('Date is not valid.', { field: 'date', value: date });
    throw e;
  }
}
