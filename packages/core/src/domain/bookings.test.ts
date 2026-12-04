import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import type { ClockPort } from '../ports/clock.js';
import type { EmailMessage, EmailPort } from '../ports/email.js';
import type { BookingId, EngineConfig, Instant, StaffMemberId } from '../types.js';
import { getAvailability } from './availability.js';
import { type BookingDeps, bookDirect, cancelBooking, reschedule } from './bookings.js';
import { cancelHold, createHold } from './holds.js';

const OWNER = 'owner-secret';
const t = (v: string) => v as Instant;

// 2026-06-01 is a Monday; Madrid is UTC+2 in June, so 09:00 local = 07:00Z.
const START = '2026-06-01T07:00:00Z';
const NOW = '2026-05-01T00:00:00Z';

function config(over: Record<string, unknown> = {}): EngineConfig {
  const hours = [1, 2, 3, 4, 5].map((d) => ({
    dayOfWeek: d,
    startLocalTime: '09:00',
    endLocalTime: '12:00',
  }));
  return {
    businessTimeZone: 'Europe/Madrid',
    services: [{ id: 'cut', durationMinutes: 60, bufferMinutes: 0, eligibleStaff: ['ana', 'bo'] }],
    staff: [
      { id: 'ana', capacity: 1, workingHours: hours, timeOff: [] },
      { id: 'bo', capacity: 1, workingHours: hours, timeOff: [] },
    ],
    holidays: [],
    minimumLeadTimeMinutes: 60,
    holdDurationMinutes: 15,
    maxConfirmationAttempts: 3,
    idempotencyKeyRetentionMinutes: 60,
    ...over,
  } as unknown as EngineConfig;
}

async function setup(over: Record<string, unknown> = {}, emailOk = true) {
  let nowValue = NOW;
  const clock: ClockPort = { now: () => Promise.resolve(t(nowValue)) };
  const storage = new MemoryStorageAdapter({ clock });
  await storage.putConfig(config(over));
  const sent: EmailMessage[] = [];
  const email: EmailPort = {
    send: (m) => {
      sent.push(m);
      return Promise.resolve(emailOk ? { delivered: true } : { delivered: false, reason: 'down' });
    },
  };
  const logs: unknown[] = [];
  const deps: BookingDeps = {
    storage,
    clock,
    email,
    ownerCredential: OWNER,
    log: (e) => logs.push(e),
  };
  return {
    deps,
    storage,
    sent,
    logs,
    setNow: (v: string) => {
      nowValue = v;
    },
  };
}

let n = 0;
const key = () => `k-${++n}`;
const bookReq = (over: Record<string, unknown> = {}) => ({
  ownerCredential: OWNER,
  serviceSequence: ['cut'],
  start: START,
  staffAssignments: ['ana'],
  customer: { name: 'Eva', email: 'eva@example.com' },
  idempotencyKey: key(),
  ...over,
});

async function booked(env: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
  const r = await bookDirect(env.deps, bookReq(over));
  if (!r.ok || r.value.managementToken === undefined) throw new Error(JSON.stringify(r));
  return { id: r.value.bookingId, token: r.value.managementToken };
}

const active = (env: Awaited<ReturnType<typeof setup>>, staff = 'ana') =>
  env.storage.listActiveBlocks(staff as StaffMemberId, {
    start: t('2026-06-01T00:00:00Z'),
    end: t('2026-06-02T00:00:00Z'),
  });

describe('bookDirect', () => {
  it('creates a confirmed booking and returns the token once (Req 9.1, 9.7)', async () => {
    const env = await setup();
    const req = bookReq();
    const r = await bookDirect(env.deps, req);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.status).toBe('confirmed');
    expect(r.value.managementToken).toBeTruthy();
    expect(await active(env)).toHaveLength(1);
    expect((await env.storage.getBooking(r.value.bookingId))?.status).toBe('confirmed');

    const again = await bookDirect(env.deps, req);
    expect(again.ok && again.value.managementToken).toBeFalsy();
    expect(again.ok && again.value.bookingId).toBe(r.value.bookingId);
    expect(await active(env)).toHaveLength(1);
  });

  it('rejects a missing or wrong owner credential without effects (Req 9.3)', async () => {
    const env = await setup();
    for (const over of [{ ownerCredential: 'nope' }, { ownerCredential: undefined }]) {
      const r = await bookDirect(env.deps, bookReq(over));
      expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
    }
    expect(await active(env)).toHaveLength(0);
  });

  it('returns SLOT_UNAVAILABLE on overlap and leaves claims unchanged (Req 9.5)', async () => {
    const env = await setup();
    await booked(env);
    const r = await bookDirect(env.deps, bookReq({ start: '2026-06-01T07:30:00Z' }));
    expect(!r.ok && r.error.code).toBe('SLOT_UNAVAILABLE');
    expect(await active(env)).toHaveLength(1);
  });
});

describe('cancelBooking', () => {
  it('cancels with the token, frees the slot, invalidates the token, sends one notice', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    env.sent.length = 0;
    const r = await cancelBooking(env.deps, { id, managementToken: token, idempotencyKey: key() });
    expect(r.ok && r.value.status).toBe('cancelled');
    expect(await active(env)).toHaveLength(0);
    expect(env.sent).toHaveLength(1);
    expect(env.sent[0]?.body).not.toContain(token);
    const again = await cancelBooking(env.deps, {
      id,
      managementToken: token,
      idempotencyKey: key(),
    });
    // The old token proves nothing now, so the status is not revealed (Req 11.8).
    expect(!again.ok && again.error.code).toBe('UNAUTHORIZED');
    expect(!again.ok && again.error.details).toBeUndefined();
    const owner = await cancelBooking(env.deps, {
      id,
      ownerCredential: OWNER,
      idempotencyKey: key(),
    });
    expect(!owner.ok && owner.error.details?.status).toBe('cancelled');
  });

  it('answers an unknown id like a real one for callers without the owner credential', async () => {
    const env = await setup();
    const { id } = await booked(env);
    const real = await cancelBooking(env.deps, {
      id,
      managementToken: 'wrong',
      idempotencyKey: key(),
    });
    const unknown = await cancelBooking(env.deps, {
      id: 'nope',
      managementToken: 'wrong',
      idempotencyKey: key(),
    });
    expect(!unknown.ok && unknown.error).toEqual(!real.ok && real.error);
    expect(!unknown.ok && unknown.error.code).toBe('UNAUTHORIZED');
    const resched = await reschedule(env.deps, {
      bookingId: 'nope',
      newStart: '2026-06-01T09:00:00Z',
      managementToken: 'wrong',
      idempotencyKey: key(),
    });
    expect(!resched.ok && resched.error.code).toBe('UNAUTHORIZED');
  });

  it('accepts the owner credential and rejects a code or wrong token without revealing status', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    for (const extra of [
      { confirmationCode: 'ABCD2345' },
      { managementToken: 'wrong' },
      { managementToken: token, confirmationCode: 'ABCD2345' },
      {},
    ]) {
      const r = await cancelBooking(env.deps, { id, idempotencyKey: key(), ...extra });
      expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
      expect(!r.ok && r.error.details).toBeUndefined();
    }
    expect((await env.storage.getBooking(id))?.status).toBe('confirmed');
    const ok = await cancelBooking(env.deps, { id, ownerCredential: OWNER, idempotencyKey: key() });
    expect(ok.ok).toBe(true);
  });

  it('reports a missing booking', async () => {
    const env = await setup();
    const r = await cancelBooking(env.deps, {
      id: 'nope',
      ownerCredential: OWNER,
      idempotencyKey: key(),
    });
    expect(!r.ok && r.error.details?.reason).toBe('BOOKING_NOT_FOUND');
  });

  it('enforces the deadline and accepts the exact limit (Req 11.6, 11.7)', async () => {
    const env = await setup({ cancellationDeadlineMinutes: 120 });
    const { id, token } = await booked(env);
    env.setNow('2026-06-01T05:00:01Z');
    const late = await cancelBooking(env.deps, {
      id,
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!late.ok && late.error.code).toBe('DEADLINE_PASSED');
    expect(await active(env)).toHaveLength(1);
    env.setNow('2026-06-01T05:00:00Z');
    const edge = await cancelBooking(env.deps, {
      id,
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(edge.ok).toBe(true);
  });

  it('logs a masked email when the notice fails and keeps the cancellation (Req 18.7)', async () => {
    const env = await setup({}, false);
    const { id, token } = await booked(env);
    const r = await cancelBooking(env.deps, { id, managementToken: token, idempotencyKey: key() });
    expect(r.ok).toBe(true);
    const logged = JSON.stringify(env.logs);
    expect(logged).toContain('ev***@example.com');
    expect(logged).not.toContain('eva@example.com');
  });
});

describe('reschedule', () => {
  it('moves the booking, keeps id and token, and returns no token (Req 12.3)', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    const r = await reschedule(env.deps, {
      bookingId: id,
      newStart: '2026-06-01T09:00:00Z',
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(JSON.stringify(r.value)).not.toContain(token);
    expect(r.value.start).toBe('2026-06-01T09:00:00Z');
    const stored = await env.storage.getBooking(id as BookingId);
    expect(stored?.status).toBe('confirmed');
    expect(stored?.blocks[0]?.start).toBe('2026-06-01T09:00:00Z');
    const blocks = await active(env);
    expect(blocks).toHaveLength(1);
    // Token still works.
    const c = await cancelBooking(env.deps, { id, managementToken: token, idempotencyKey: key() });
    expect(c.ok).toBe(true);
  });

  it('accepts a new slot overlapping only its own old block (Req 12.6)', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    const r = await reschedule(env.deps, {
      bookingId: id,
      newStart: '2026-06-01T07:30:00Z',
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(r.ok).toBe(true);
    const blocks = await active(env);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.start).toBe('2026-06-01T07:30:00Z');
  });

  it('keeps the original booking when the new slot is taken (Req 12.2)', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    await booked(env, { start: '2026-06-01T08:30:00Z' });
    const r = await reschedule(env.deps, {
      bookingId: id,
      newStart: '2026-06-01T08:00:00Z',
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!r.ok && r.error.code).toBe('SLOT_UNAVAILABLE');
    const stored = await env.storage.getBooking(id as BookingId);
    expect(stored?.blocks[0]?.start).toBe(START);
    expect(await active(env)).toHaveLength(2);
  });

  it('rejects rule violations, bad credentials, and the deadline without changes', async () => {
    const env = await setup({ cancellationDeadlineMinutes: 120 });
    const { id, token } = await booked(env);
    const base = { bookingId: id, newStart: '2026-06-01T09:00:00Z' };
    const outside = await reschedule(env.deps, {
      ...base,
      newStart: '2026-06-01T20:00:00Z',
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!outside.ok && outside.error.details?.reason).toBe('OUTSIDE_WORKING_HOURS');
    const code = await reschedule(env.deps, {
      ...base,
      confirmationCode: 'ABCD2345',
      idempotencyKey: key(),
    });
    expect(!code.ok && code.error.code).toBe('UNAUTHORIZED');
    env.setNow('2026-06-01T06:00:00Z');
    const late = await reschedule(env.deps, {
      ...base,
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!late.ok && late.error.code).toBe('DEADLINE_PASSED');
    expect((await env.storage.getBooking(id as BookingId))?.blocks[0]?.start).toBe(START);
  });

  it('rejects a nonexistent local time before any effect (Req 20.7)', async () => {
    const env = await setup();
    const { id, token } = await booked(env);
    const r = await reschedule(env.deps, {
      bookingId: id,
      newStart: '2026-03-29T02:30:00',
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!r.ok && r.error.code).toBe('LOCAL_TIME_NONEXISTENT');
  });
});

describe('Property 7: Cancelling frees capacity', () => {
  // Feature: booking-engine-core, Property 7: Cancelling frees capacity
  // **Validates: Requirements 11.1, 11.2, 11.3, 11.5, 11.12**
  type Env = Awaited<ReturnType<typeof setup>>;
  const WINDOW = { start: t('2026-06-01T00:00:00Z'), end: t('2026-06-02T00:00:00Z') };
  const STARTS = ['2026-06-01T07:00:00Z', '2026-06-01T08:00:00Z', '2026-06-01T09:00:00Z'];

  const slots = async (env: Env) => {
    const r = await getAvailability(
      { storage: env.storage, clock: env.deps.clock },
      {
        serviceSequence: ['cut'],
        startDate: '2026-06-01',
        endDate: '2026-06-01',
        staffMemberId: 'ana',
      },
    );
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return r.value.map((s) => s.start as string);
  };

  // Serialized view of everything the cancel operations may touch (idempotency records excluded).
  const snapshot = async (env: Env, ids: string[]) =>
    JSON.stringify({
      blocks: await env.storage.listActiveBlocks('ana' as StaffMemberId, WINDOW),
      bookings: await Promise.all(ids.map((i) => env.storage.getBooking(i as BookingId))),
      holds: await Promise.all(ids.map((i) => env.storage.getHold(i as never))),
    });

  const scenario = fc.record({
    kind: fc.constantFrom('booking', 'hold'),
    start: fc.constantFrom(...STARTS),
    viaOwner: fc.boolean(),
    prior: fc.constantFrom('active', 'cancelled', 'expired'),
  });

  it('frees blocks and slot, invalidates the secret; repeats leave storage unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ kind, start, viaOwner, prior }) => {
        const env = await setup();
        let id: string;
        let secret: string;
        let creds: Record<string, unknown>;
        let cancel: (c: Record<string, unknown>) => Promise<{ ok: boolean; error?: unknown }>;
        if (kind === 'booking') {
          const b = await booked(env, { start });
          id = b.id;
          secret = b.token;
          creds = viaOwner ? { ownerCredential: OWNER } : { managementToken: b.token };
          cancel = (c) => cancelBooking(env.deps, { id, idempotencyKey: key(), ...c });
        } else {
          const r = await createHold(env.deps, {
            serviceSequence: ['cut'],
            start,
            staffAssignments: ['ana'],
            customer: { name: 'Eva', email: 'eva@example.com' },
            idempotencyKey: key(),
          });
          if (!r.ok) throw new Error(JSON.stringify(r.error));
          id = r.value.holdId;
          secret = /code is ([A-Z0-9]+)\./.exec(env.sent.at(-1)?.body ?? '')?.[1] ?? '';
          creds = viaOwner ? { ownerCredential: OWNER } : { confirmationCode: secret };
          cancel = (c) => cancelHold(env.deps, { id, idempotencyKey: key(), ...c });
        }
        const statusOf = async () =>
          (kind === 'booking'
            ? await env.storage.getBooking(id as BookingId)
            : await env.storage.getHold(id as never)
          )?.status;

        if (prior === 'expired') {
          if (kind === 'booking') return; // only holds expire
          env.setNow('2026-05-01T00:15:00Z'); // exact expiry instant
          await cancel({ ownerCredential: OWNER }); // lazy expiry marks the hold expired
          expect(await statusOf()).toBe('expired');
        } else {
          expect(await slots(env)).not.toContain(start);
          if (prior === 'cancelled') {
            expect((await cancel({ ownerCredential: OWNER })).ok).toBe(true);
          } else {
            const r = await cancel(creds);
            expect(r.ok).toBe(true);
            expect(await statusOf()).toBe('cancelled');
          }
          expect(await env.storage.listActiveBlocks('ana' as StaffMemberId, WINDOW)).toHaveLength(
            0,
          );
          expect(await slots(env)).toContain(start);
        }

        const expected = prior === 'expired' ? 'expired' : 'cancelled';
        expect(await env.storage.listActiveBlocks('ana' as StaffMemberId, WINDOW)).toHaveLength(0);
        // Repeat with the (now invalidated) secret and with the owner credential.
        for (const c of [
          { ...(kind === 'booking' ? { managementToken: secret } : { confirmationCode: secret }) },
          { ownerCredential: OWNER },
        ]) {
          const before = await snapshot(env, [id]);
          const r = await cancel(c);
          expect(r.ok).toBe(false);
          const e = r.error as { code: string; details?: { status?: string } };
          if (c.ownerCredential !== undefined || e.code !== 'UNAUTHORIZED') {
            expect(e.details?.status).toBe(expected);
          }
          expect(await snapshot(env, [id])).toBe(before);
        }
      }),
      { numRuns: 100 },
    );
  });
});
