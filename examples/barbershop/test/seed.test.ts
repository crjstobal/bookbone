import { describe, expect, it } from 'vitest';
import type { BookingEngine, Slot } from '@bookbone/core';
import { DEFAULT_FIXED_INSTANT } from '../src/clocks.js';
import { engineConfig } from '../src/bookbone.config.js';
import { createLocalRuntime } from '../src/runtime.js';
import { seedAppointments, seedDemo } from '../src/seed.js';

const ZONE = 'Europe/Madrid';
const LEAD_MINUTES = 60;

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
  // Two passes settle on the right offset away from a clock change.
  let epoch = naive - zoneOffsetMinutes(naive, zone) * 60000;
  epoch = naive - zoneOffsetMinutes(epoch, zone) * 60000;
  return epoch;
}

async function freshRuntime() {
  const runtime = createLocalRuntime();
  const loaded = await runtime.engine.loadConfig(engineConfig);
  expect(loaded.ok).toBe(true);
  return runtime;
}

describe('seed data shape', () => {
  it('has between 3 and 10 appointments', () => {
    expect(seedAppointments.length).toBeGreaterThanOrEqual(3);
    expect(seedAppointments.length).toBeLessThanOrEqual(10);
  });

  it('uses only @example.com emails', () => {
    for (const appointment of seedAppointments) {
      expect(appointment.customer.email, appointment.idempotencyKey).toMatch(/@example\.com$/);
    }
  });

  it('uses a distinct fixed idempotency key per appointment', () => {
    const keys = seedAppointments.map((a) => a.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('starts every appointment later than the default fixed instant plus the lead time', () => {
    expect(engineConfig.minimumLeadTimeMinutes).toBe(LEAD_MINUTES);
    const earliest = Date.parse(DEFAULT_FIXED_INSTANT) + LEAD_MINUTES * 60_000;
    for (const appointment of seedAppointments) {
      const start = localToEpochMs(appointment.start, ZONE);
      expect(start, `${appointment.idempotencyKey} (${appointment.start})`).toBeGreaterThan(
        earliest,
      );
    }
  });

  it('avoids the 2026 Europe/Madrid clock-change dates', () => {
    for (const appointment of seedAppointments) {
      expect(appointment.start.slice(0, 10), appointment.idempotencyKey).not.toBe('2026-03-29');
      expect(appointment.start.slice(0, 10), appointment.idempotencyKey).not.toBe('2026-10-25');
    }
  });
});

describe('seedDemo', () => {
  it('creates one confirmed booking per appointment', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const result = await seedDemo(engine, ownerCredential);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(seedAppointments.length);
    for (const booking of result.value) expect(booking.status).toBe('confirmed');
    expect(new Set(result.value.map((b) => b.bookingId)).size).toBe(seedAppointments.length);
  });

  it('leaves the same bookings when run twice with the same storage and keys', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const first = await seedDemo(engine, ownerCredential);
    const second = await seedDemo(engine, ownerCredential);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.map((b) => b.bookingId)).toEqual(first.value.map((b) => b.bookingId));
  });

  it('stops at a rejected entry, names its key and the error code, and books nothing later', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const brokenIndex = 2;
    const brokenKey = seedAppointments[brokenIndex]?.idempotencyKey;
    let calls = 0;
    // Same engine, but the third entry gets a staff member that is not eligible for its service.
    const wrapped: BookingEngine = {
      ...engine,
      bookDirect(input: unknown) {
        calls += 1;
        if (calls === brokenIndex + 1) {
          return engine.bookDirect({ ...(input as object), staffAssignments: ['diego'] });
        }
        return engine.bookDirect(input);
      },
    };

    const result = await seedDemo(wrapped, ownerCredential);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(result.error.details).toMatchObject({
      idempotencyKey: brokenKey,
      engineCode: 'VALIDATION_ERROR',
    });
    expect(result.error.message).toContain(String(brokenKey));
    expect(calls).toBe(brokenIndex + 1);

    // The first later entry (seed-004: mens-cut, diego, 2026-12-10 12:00) was never booked.
    const later = seedAppointments[brokenIndex + 1];
    expect(later).toBeDefined();
    const availability = await engine.getAvailability({
      serviceSequence: later?.serviceSequence,
      startDate: later?.start.slice(0, 10),
      endDate: later?.start.slice(0, 10),
    });
    expect(availability.ok).toBe(true);
    if (!availability.ok) return;
    const offered = (availability.value as readonly Slot[]).some((slot) =>
      slot.blocks.some((block) => block.staffMemberId === later?.staffAssignments[0]),
    );
    expect(offered).toBe(true);
  });
});
