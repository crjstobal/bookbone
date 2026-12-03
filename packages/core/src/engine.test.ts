import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from './adapters/memory-storage.js';
import { createEngine, createLogger } from './engine.js';
import { BOOKBONE_CORE_VERSION, ConsoleEmailAdapter } from './index.js';
import type { Instant } from './types.js';

const config = {
  businessTimeZone: 'Europe/Madrid',
  staff: [
    {
      id: 'a',
      capacity: 1,
      workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '17:00' }],
      timeOff: [],
    },
  ],
  services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
  holidays: [],
  minimumLeadTimeMinutes: 0,
  holdDurationMinutes: 10,
  maxConfirmationAttempts: 5,
  idempotencyKeyRetentionMinutes: 1440,
};

const email = { send: () => Promise.resolve({ delivered: true as const }) };
const okClock = { now: () => Promise.resolve('2026-06-01T05:00:00Z' as Instant) };
const badClock = { now: () => Promise.reject(new Error('down')) };

const holdInput = {
  serviceSequence: ['s'],
  start: '2026-06-01T09:00:00Z',
  staffAssignments: ['a'],
  customer: { name: 'Ana Perez', email: 'ana@example.com' },
  idempotencyKey: 'k1',
};

describe('createEngine', () => {
  it('keeps the existing export and runs hold, confirm and cancel end to end', async () => {
    expect(BOOKBONE_CORE_VERSION).toBe('0.1.0');
    const storage = new MemoryStorageAdapter();
    const engine = createEngine({
      storage,
      clock: okClock,
      email,
      ownerCredential: 'owner-secret',
    });
    expect((await engine.loadConfig(config)).ok).toBe(true);
    const hold = await engine.createHold(holdInput);
    expect(hold.ok).toBe(true);
    if (!hold.ok) return;
    const confirmed = await engine.confirmHold({
      holdId: hold.value.holdId,
      ownerCredential: 'owner-secret',
      idempotencyKey: 'k2',
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const cancelled = await engine.cancel({
      id: confirmed.value.bookingId,
      ownerCredential: 'owner-secret',
      idempotencyKey: 'k3',
    });
    expect(cancelled.ok && cancelled.value.status).toBe('cancelled');
  });

  it('cancels a Hold when the id names a Hold', async () => {
    const engine = createEngine({
      storage: new MemoryStorageAdapter(),
      clock: okClock,
      email,
      ownerCredential: 'owner-secret',
    });
    await engine.loadConfig(config);
    const hold = await engine.createHold(holdInput);
    if (!hold.ok) throw new Error('hold failed');
    const r = await engine.cancel({
      id: hold.value.holdId,
      ownerCredential: 'owner-secret',
      idempotencyKey: 'k4',
    });
    expect(r.ok).toBe(true);
  });

  it('maps a clock failure to VALIDATION_ERROR without mutating storage', async () => {
    const storage = new MemoryStorageAdapter();
    await createEngine({ storage, clock: okClock, email, ownerCredential: 'x' }).loadConfig(config);
    const engine = createEngine({ storage, clock: badClock, email, ownerCredential: 'x' });
    const r = await engine.createHold(holdInput);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('VALIDATION_ERROR');
    expect(r.error.details?.cause).toBe('clock_failure');
    expect(
      await storage.listActiveBlocks('a' as never, {
        start: '2026-01-01T00:00:00Z' as Instant,
        end: '2027-01-01T00:00:00Z' as Instant,
      }),
    ).toEqual([]);
  });
});

describe('createLogger', () => {
  it('masks the email and drops secret and name fields', () => {
    const records: Record<string, unknown>[] = [];
    createLogger((r) => records.push({ ...r })).log({
      event: 'notice_failed',
      notice: 'booking_confirmed',
      bookingId: 'b1',
      email: 'ana@example.com',
      ...({ name: 'Ana Perez', managementToken: 'tok' } as object),
    } as never);
    const line = JSON.stringify(records);
    expect(line).not.toContain('ana@example.com');
    expect(line).not.toContain('Ana Perez');
    expect(line).not.toContain('tok');
    expect(records[0]?.email).toBe('an***@example.com');
  });

  it('ConsoleEmailAdapter is exported', () => {
    expect(typeof ConsoleEmailAdapter).toBe('function');
  });
});
