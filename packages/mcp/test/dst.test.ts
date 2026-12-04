// Requirements 8.4, 8.5, 8.10, 11.8: clock-change errors reach the agent and the server never picks an offset.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Instant } from '@bookbone/core';
import { FixedClock } from '../src/runtime.js';
import { TEST_CUSTOMER, createTestPair, confirmationCodes } from './helpers.js';
import type { TestPair, ToolCallOutcome } from './helpers.js';

const CONFIG_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures/madrid-dst.config.ts',
);
const ZONE = 'Europe/Madrid';
// 2027 clock changes in Madrid, checked against the polyfill below rather than assumed.
const SPRING_DATE = '2027-03-28';
const FALL_DATE = '2027-10-31';
const GAP_LOCAL = `${SPRING_DATE}T02:30:00`; // 02:00 -> 03:00 is skipped
const OVERLAP_LOCAL = `${FALL_DATE}T02:30:00`; // 02:00-03:00 happens twice
const EARLIER_OFFSET = '+02:00';
const LATER_OFFSET = '+01:00';

let pair: TestPair | undefined;
afterEach(async () => {
  await pair?.close();
  pair = undefined;
});

async function open(): Promise<TestPair> {
  // Test-owned clock, well before both dates, so lead time never interferes.
  const clock = new FixedClock('2027-03-01T00:00:00.000Z' as Instant);
  pair = await createTestPair({ configPath: CONFIG_PATH, seed: false, clock });
  return pair;
}

function book(p: TestPair, start: string, key: string): Promise<ToolCallOutcome> {
  return p.call('create_booking', {
    serviceSequence: ['cut'],
    start,
    staffAssignments: ['sam'],
    customer: TEST_CUSTOMER,
    idempotencyKey: key,
  });
}

// Wall clock and UTC offset of an instant in the business zone, via Intl (no extra dependency).
function wallClock(utc: string): { local: string; offset: string } {
  const instant = new Date(utc);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'longOffset',
  }).formatToParts(instant);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
  return {
    local: `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`,
    offset,
  };
}

describe('fixture dates (verified with Intl.DateTimeFormat)', () => {
  it('has a gap on the spring date and an overlap on the fall date in Europe/Madrid', () => {
    // Spring: the change happens at 01:00Z. No instant shows 02:30 on the wall clock.
    const beforeGap = wallClock(`${SPRING_DATE}T00:30:00Z`);
    const afterGap = wallClock(`${SPRING_DATE}T01:30:00Z`);
    expect(beforeGap).toEqual({ local: `${SPRING_DATE}T01:30:00`, offset: '+01:00' });
    expect(afterGap).toEqual({ local: `${SPRING_DATE}T03:30:00`, offset: '+02:00' });

    // Fall: the change happens at 01:00Z. Two instants show 02:30, with different offsets.
    const first = wallClock(`${FALL_DATE}T00:30:00Z`);
    const second = wallClock(`${FALL_DATE}T01:30:00Z`);
    expect(first).toEqual({ local: OVERLAP_LOCAL, offset: EARLIER_OFFSET });
    expect(second).toEqual({ local: OVERLAP_LOCAL, offset: LATER_OFFSET });
  });
});

describe('clock-change errors from create_booking', () => {
  it('returns LOCAL_TIME_AMBIGUOUS with both offsets for a fall-back overlap start', async () => {
    const p = await open();
    const out = await book(p, OVERLAP_LOCAL, 'dst-ambiguous');
    expect(out.isError).toBe(true);
    expect(out.data['code']).toBe('LOCAL_TIME_AMBIGUOUS');
    const details = out.data['details'] as Record<string, unknown>;
    expect([...(details['offsets'] as string[])].sort()).toEqual(
      [LATER_OFFSET, EARLIER_OFFSET].sort(),
    );
    expect(out.data['nextStep']).toEqual(expect.stringContaining('offset'));
  });

  it('returns LOCAL_TIME_NONEXISTENT for a spring-forward gap start', async () => {
    const p = await open();
    const out = await book(p, GAP_LOCAL, 'dst-nonexistent');
    expect(out.isError).toBe(true);
    expect(out.data['code']).toBe('LOCAL_TIME_NONEXISTENT');
    expect(out.data['nextStep']).toEqual(expect.stringContaining('does not exist'));
  });

  it('accepts a repeat with an explicit offset, for each offset in details', async () => {
    const p = await open();
    const first = await book(p, OVERLAP_LOCAL, 'dst-retry');
    const offsets = (first.data['details'] as { offsets: string[] }).offsets;
    expect(offsets).toHaveLength(2);
    for (const [i, offset] of offsets.entries()) {
      const retry = await book(p, `${OVERLAP_LOCAL}${offset}`, `dst-retry-${i}`);
      expect(retry.data['code']).not.toBe('LOCAL_TIME_AMBIGUOUS');
      expect(retry.data['code']).not.toBe('LOCAL_TIME_NONEXISTENT');
      expect(retry.isError).toBe(false);
      expect(retry.data['status']).toBe('held');
    }
  });

  it('never picks an offset on its own: a rejected call creates no hold and sends no email', async () => {
    const p = await open();
    const out = await book(p, OVERLAP_LOCAL, 'dst-no-choice');
    expect(out.data['code']).toBe('LOCAL_TIME_AMBIGUOUS');
    expect(confirmationCodes(p.captured)).toHaveLength(0);
    // Both instants of the overlap are still offered, so neither was claimed.
    const avail = await p.call('get_availability', {
      serviceSequence: ['cut'],
      startDate: FALL_DATE,
      endDate: FALL_DATE,
      limit: 200,
    });
    const starts = (avail.data['slots'] as { start: string }[]).map((s) => s.start);
    expect(starts).toContain('2027-10-31T00:30:00Z');
    expect(starts).toContain('2027-10-31T01:30:00Z');
  });
});
