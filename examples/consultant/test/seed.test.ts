import { describe, expect, it } from 'vitest';
import type { BookingEngine } from '@bookbone/core';
import { engineConfig } from '../src/bookbone.config.js';
import { DEFAULT_FIXED_INSTANT } from '../src/clocks.js';
import { createLocalRuntime } from '../src/runtime.js';
import { seedAppointments, seedDemo } from '../src/seed.js';

const ZONE = 'America/Los_Angeles';
const LEAD_MINUTES = 240;
const HOLIDAY = '2026-12-25';
const TOM_OFF = ['2026-12-14', '2026-12-15'];

/** Offset of `zone` at the given UTC epoch, in minutes (east of UTC is positive). */
function zoneOffsetMinutes(epochMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - Math.floor(epochMs / 1000) * 1000) / 60000);
}

/** Converts a "YYYY-MM-DDTHH:mm" wall-clock time in `zone` to a UTC epoch in milliseconds. */
function localToEpochMs(local: string, zone: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (match === null) throw new Error(`Not a local date-time: ${local}`);
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  let epoch = naive - zoneOffsetMinutes(naive, zone) * 60000;
  epoch = naive - zoneOffsetMinutes(epoch, zone) * 60000;
  return epoch;
}

function minutesOfDay(local: string): number {
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

function weekday(local: string): number {
  return new Date(`${local.slice(0, 10)}T00:00:00Z`).getUTCDay();
}

async function freshRuntime() {
  const runtime = createLocalRuntime({ quietEmail: true });
  const loaded = await runtime.engine.loadConfig(engineConfig);
  expect(loaded.ok).toBe(true);
  return runtime;
}

describe('seed data shape', () => {
  it('has 5 to 6 appointments with @example.com emails and distinct keys', () => {
    expect(seedAppointments.length).toBeGreaterThanOrEqual(5);
    expect(seedAppointments.length).toBeLessThanOrEqual(6);
    for (const a of seedAppointments) expect(a.customer.email).toMatch(/@example\.com$/);
    const keys = seedAppointments.map((a) => a.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('covers both staff and all three services', () => {
    const staff = new Set(seedAppointments.flatMap((a) => a.staffAssignments));
    const services = new Set(seedAppointments.flatMap((a) => a.serviceSequence));
    expect([...staff].sort()).toEqual(['priya', 'tom']);
    expect([...services].sort()).toEqual(['intro-call', 'strategy-session', 'workshop']);
  });

  it('satisfies weekday, hours, lunch, holiday, time-off and lead-time constraints', () => {
    expect(engineConfig.minimumLeadTimeMinutes).toBe(LEAD_MINUTES);
    const earliest = Date.parse(DEFAULT_FIXED_INSTANT) + LEAD_MINUTES * 60_000;
    for (const a of seedAppointments) {
      const label = `${a.idempotencyKey} (${a.start})`;
      const date = a.start.slice(0, 10);
      const day = weekday(a.start);
      expect(day, label).toBeGreaterThanOrEqual(1);
      expect(day, label).toBeLessThanOrEqual(5);
      expect(date, label).not.toBe(HOLIDAY);
      if (a.staffAssignments.includes('tom' as never)) {
        expect(TOM_OFF, label).not.toContain(date);
      }
      expect(localToEpochMs(a.start, ZONE), label).toBeGreaterThan(earliest);
      // Service plus buffer must fit entirely in the morning or the afternoon interval.
      const total = a.serviceSequence.reduce((sum, id) => {
        const s = engineConfig.services.find((svc) => svc.id === id);
        return sum + (s?.durationMinutes ?? 0);
      }, 0);
      const startMin = minutesOfDay(a.start);
      const fitsMorning = startMin >= 9 * 60 && startMin + total <= 12 * 60;
      const fitsAfternoon = startMin >= 13 * 60 && startMin + total <= 17 * 60;
      expect(fitsMorning || fitsAfternoon, label).toBe(true);
      expect(date, label).not.toBe('2026-03-08');
      expect(date, label).not.toBe('2026-11-01');
    }
  });
});

describe('seedDemo', () => {
  it('books every appointment as confirmed, one result per entry', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const result = await seedDemo(engine, ownerCredential);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(seedAppointments.length);
    for (const booking of result.value) expect(booking.status).toBe('confirmed');
    expect(new Set(result.value.map((b) => b.bookingId)).size).toBe(seedAppointments.length);
  });

  it('leaves one booking per idempotency key when run twice', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const first = await seedDemo(engine, ownerCredential);
    const second = await seedDemo(engine, ownerCredential);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.map((b) => b.bookingId)).toEqual(first.value.map((b) => b.bookingId));
  });

  it('rejects an appointment with no eligible staff and names its idempotency key', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const brokenIndex = 2;
    const brokenKey = seedAppointments[brokenIndex]?.idempotencyKey;
    let calls = 0;
    // The third entry (workshop) gets priya, who is not eligible for it.
    const wrapped: BookingEngine = {
      ...engine,
      bookDirect(input: unknown) {
        calls += 1;
        if (calls === brokenIndex + 1) {
          return engine.bookDirect({ ...(input as object), staffAssignments: ['priya'] });
        }
        return engine.bookDirect(input);
      },
    };
    const result = await seedDemo(wrapped, ownerCredential);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details).toMatchObject({
      idempotencyKey: brokenKey,
      engineCode: result.error.code,
    });
    expect(result.error.message).toContain(String(brokenKey));
    expect(calls).toBe(brokenIndex + 1);
  });
});
