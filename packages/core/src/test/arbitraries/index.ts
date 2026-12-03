// Shared fast-check generators for time-related property tests.
import fc from 'fast-check';
import type { IanaZone, Instant } from '../../types.js';

export const DST_ZONES = [
  'Europe/Madrid',
  'America/New_York',
  'Australia/Lord_Howe',
  'Pacific/Chatham',
] as IanaZone[];

export const dstZoneArb: fc.Arbitrary<IanaZone> = fc.constantFrom(...DST_ZONES);

// 1970-01-01 .. 2100-01-01, whole seconds.
const MIN_EPOCH = 0;
const MAX_EPOCH = 4_102_444_800;

export const epochSecondsArb: fc.Arbitrary<number> = fc.integer({ min: MIN_EPOCH, max: MAX_EPOCH });

/** Format epoch seconds as "YYYY-MM-DDTHH:mm:ssZ" without any time library. */
export function isoFromEpoch(seconds: number): Instant {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z') as Instant;
}

export const instantArb: fc.Arbitrary<Instant> = epochSecondsArb.map(isoFromEpoch);

/** Known spring-forward and fall-back transition instants (UTC) per zone. */
export interface Transition {
  readonly zone: IanaZone;
  readonly kind: 'spring-forward' | 'fall-back';
  readonly instant: Instant;
}

const t = (zone: string, kind: Transition['kind'], instant: string): Transition => ({
  zone: zone as IanaZone,
  kind,
  instant: instant as Instant,
});

export const KNOWN_TRANSITIONS: readonly Transition[] = [
  t('Europe/Madrid', 'spring-forward', '2026-03-29T01:00:00Z'),
  t('Europe/Madrid', 'fall-back', '2026-10-25T01:00:00Z'),
  t('Europe/Madrid', 'spring-forward', '2025-03-30T01:00:00Z'),
  t('Europe/Madrid', 'fall-back', '2025-10-26T01:00:00Z'),
  t('America/New_York', 'spring-forward', '2026-03-08T07:00:00Z'),
  t('America/New_York', 'fall-back', '2026-11-01T06:00:00Z'),
  t('America/New_York', 'spring-forward', '2025-03-09T07:00:00Z'),
  t('America/New_York', 'fall-back', '2025-11-02T06:00:00Z'),
  // Lord Howe shifts by 30 minutes (UTC+11 <-> UTC+10:30).
  t('Australia/Lord_Howe', 'spring-forward', '2025-10-04T15:30:00Z'),
  t('Australia/Lord_Howe', 'fall-back', '2026-04-04T15:00:00Z'),
  t('Australia/Lord_Howe', 'fall-back', '2025-04-05T15:00:00Z'),
  // Chatham: UTC+12:45 <-> UTC+13:45.
  t('Pacific/Chatham', 'spring-forward', '2025-09-27T14:45:00Z'),
  t('Pacific/Chatham', 'fall-back', '2026-04-04T15:45:00Z'),
  t('Pacific/Chatham', 'fall-back', '2025-04-05T15:45:00Z'),
];

export const transitionArb: fc.Arbitrary<Transition> = fc.constantFrom(...KNOWN_TRANSITIONS);

/** An instant within +/- 3 hours of a known transition, on a whole-second grid. */
export const nearTransitionArb: fc.Arbitrary<{ zone: IanaZone; instant: Instant }> = fc
  .tuple(transitionArb, fc.integer({ min: -3 * 3600, max: 3 * 3600 }))
  .map(([tr, delta]) => ({
    zone: tr.zone,
    instant: isoFromEpoch(Date.parse(tr.instant) / 1000 + delta),
  }));

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** A calendar-valid local date-time "YYYY-MM-DDTHH:mm:ss" (years 1971-2099). */
export const localDateTimeArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 1971, max: 2099 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
    fc.integer({ min: 0, max: 23 }),
    fc.integer({ min: 0, max: 59 }),
    fc.integer({ min: 0, max: 59 }),
  )
  .map(
    ([y, mo, d, h, mi, s]) => `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`,
  );

/** Local date-times within +/- 3 hours of a known transition's local wall time (gaps/overlaps likely). */
export const nearTransitionLocalArb: fc.Arbitrary<{ zone: IanaZone; local: string }> = fc
  .tuple(
    transitionArb,
    fc.integer({ min: -3 * 3600, max: 3 * 3600 }),
    fc.integer({ min: -14, max: 14 }),
  )
  .map(([tr, delta, hourShift]) => {
    // Shift the UTC transition by a zone-agnostic offset window so local times straddle the change.
    const epoch = Date.parse(tr.instant) / 1000 + delta + hourShift * 3600;
    return { zone: tr.zone, local: isoFromEpoch(epoch).replace('Z', '') };
  });

/** A customer with a distinctive name and email so substring leak checks have no false hits. */
export const customerArb: fc.Arbitrary<{ name: string; email: string }> = fc
  .tuple(
    fc.stringMatching(/^[a-z]{6,10}$/),
    fc.stringMatching(/^[a-z]{6,10}$/),
    fc.stringMatching(/^[a-z]{6,10}$/),
  )
  .map(([first, last, local]) => ({
    name: `Zq${first} Xv${last}`,
    email: `qx${local}@mail-${first}.example.com`,
  }));

/** An Owner_Credential that is distinctive enough for substring leak checks. */
export const ownerCredentialArb: fc.Arbitrary<string> = fc.stringMatching(/^[A-Za-z0-9]{16,32}$/);
