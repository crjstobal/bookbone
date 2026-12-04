import { describe, expect, it } from 'vitest';
import type { BookingEngine, StaffMemberId } from '@bookbone/core';
import { engineConfig } from '../src/bookbone.config.js';
import { DEFAULT_FIXED_INSTANT } from '../src/clocks.js';
import { createLocalRuntime } from '../src/runtime.js';
import { FULL_TWO_TOP_SLOT, seedAppointments, seedDemo } from '../src/seed.js';

const LEAD_MINUTES = 120;
const HOLIDAY = '2026-12-31';
const TOKYO_OFFSET_MINUTES = 9 * 60; // Asia/Tokyo has no daylight saving time.

/** Converts a "YYYY-MM-DDTHH:mm" Tokyo wall-clock time to a UTC epoch in milliseconds. */
function tokyoToEpochMs(local: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (match === null) throw new Error(`Not a local date-time: ${local}`);
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi) - TOKYO_OFFSET_MINUTES * 60_000;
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
  it('uses @example.com emails and distinct idempotency keys', () => {
    for (const a of seedAppointments) expect(a.customer.email).toMatch(/@example\.com$/);
    const keys = seedAppointments.map((a) => a.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('spreads bookings across all three party sizes', () => {
    const services = new Set(seedAppointments.flatMap((a) => a.serviceSequence));
    expect([...services].sort()).toEqual(['party-of-2', 'party-of-4', 'party-of-6']);
  });

  it('satisfies day, service period, holiday, eligibility and lead-time constraints', () => {
    expect(engineConfig.minimumLeadTimeMinutes).toBe(LEAD_MINUTES);
    const earliest = Date.parse(DEFAULT_FIXED_INSTANT) + LEAD_MINUTES * 60_000;
    for (const a of seedAppointments) {
      const label = `${a.idempotencyKey} (${a.start})`;
      const date = a.start.slice(0, 10);
      expect(date >= '2026-12-08', label).toBe(true);
      expect(weekday(a.start), label).not.toBe(1); // Monday is closed
      expect(date, label).not.toBe(HOLIDAY);
      expect(tokyoToEpochMs(a.start), label).toBeGreaterThan(earliest);
      // Duration plus buffer must fit entirely in lunch or dinner.
      let total = 0;
      a.serviceSequence.forEach((id, i) => {
        const service = engineConfig.services.find((s) => s.id === id);
        expect(service, label).toBeDefined();
        total += (service?.durationMinutes ?? 0) + (service?.bufferMinutes ?? 0);
        expect(service?.eligibleStaff, label).toContain(a.staffAssignments[i]);
      });
      const startMin = minutesOfDay(a.start);
      const fitsLunch = startMin >= 11 * 60 + 30 && startMin + total <= 14 * 60 + 30;
      const fitsDinner = startMin >= 17 * 60 + 30 && startMin + total <= 22 * 60;
      expect(fitsLunch || fitsDinner, label).toBe(true);
    }
  });

  it('books t1 to t4 for party-of-2 at the shared slot', () => {
    const atSlot = seedAppointments.filter((a) => a.start === FULL_TWO_TOP_SLOT);
    expect(atSlot.map((a) => a.staffAssignments[0]).sort()).toEqual(['t1', 't2', 't3', 't4']);
    for (const a of atSlot) expect(a.serviceSequence).toEqual(['party-of-2']);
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

  it('confirms t1 to t4 for party-of-2 at the shared slot', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const result = await seedDemo(engine, ownerCredential);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const atSlot = result.value.filter((_, i) => seedAppointments[i]?.start === FULL_TWO_TOP_SLOT);
    expect(atSlot).toHaveLength(4);
    for (const booking of atSlot) expect(booking.status).toBe('confirmed');
  });

  it('rejects an appointment with no eligible table and names its idempotency key', async () => {
    const { engine, ownerCredential } = await freshRuntime();
    const brokenIndex = 4;
    const brokenKey = seedAppointments[brokenIndex]?.idempotencyKey;
    let calls = 0;
    // The fifth entry (party-of-4) gets t1, a 2-top that is not eligible for it.
    const wrapped: BookingEngine = {
      ...engine,
      bookDirect(input) {
        calls += 1;
        if (calls === brokenIndex + 1) {
          return engine.bookDirect({
            ...(input as object),
            staffAssignments: ['t1' as StaffMemberId],
          });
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
