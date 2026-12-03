import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  dstZoneArb,
  instantArb,
  localDateTimeArb,
  nearTransitionArb,
  nearTransitionLocalArb,
} from '../test/arbitraries/index.js';
import type { IanaZone, Instant } from '../types.js';
import { isAmbiguousLocal, isNonexistentLocal, toInstant, toZoned } from './index.js';

const NUM_RUNS = 200;

function instantRoundTrip(instant: Instant, zone: IanaZone): void {
  const local = toZoned(instant, zone);
  expect(local.ok).toBe(true);
  if (!local.ok) return;
  // Local wall-clock + its own offset must map back to the original instant.
  const back = toInstant(`${local.value.dateTime}${local.value.offset}`, zone);
  expect(back.ok).toBe(true);
  if (back.ok) expect(back.value).toBe(instant);
}

function localRoundTrip(local: string, zone: IanaZone): void {
  const gap = isNonexistentLocal(local, zone);
  const overlap = isAmbiguousLocal(local, zone);
  if (!gap.ok || !overlap.ok) throw new Error('unexpected validation failure');
  fc.pre(!gap.value && !overlap.value);
  const utc = toInstant(local, zone);
  expect(utc.ok).toBe(true);
  if (!utc.ok) return;
  const back = toZoned(utc.value, zone);
  expect(back.ok).toBe(true);
  if (back.ok) expect(back.value.dateTime).toBe(local);
}

describe('Feature: booking-engine-core, Property 3: Local-time round trip across DST', () => {
  // **Validates: Requirements 15.4, 15.5, 20.11**
  it('instant -> local -> instant returns the original instant (any instant)', () => {
    fc.assert(
      fc.property(instantArb, dstZoneArb, (instant, zone) => instantRoundTrip(instant, zone)),
      { numRuns: NUM_RUNS },
    );
  });

  it('instant -> local -> instant returns the original instant (near transitions, incl. overlaps)', () => {
    fc.assert(
      fc.property(nearTransitionArb, ({ instant, zone }) => instantRoundTrip(instant, zone)),
      { numRuns: NUM_RUNS },
    );
  });

  it('local -> instant -> local returns the original for locals that exist exactly once', () => {
    fc.assert(
      fc.property(localDateTimeArb, dstZoneArb, (local, zone) => localRoundTrip(local, zone)),
      { numRuns: NUM_RUNS },
    );
  });

  it('local -> instant -> local holds around transitions for locals that exist exactly once', () => {
    fc.assert(
      fc.property(nearTransitionLocalArb, ({ local, zone }) => localRoundTrip(local, zone)),
      { numRuns: NUM_RUNS },
    );
  });
});
