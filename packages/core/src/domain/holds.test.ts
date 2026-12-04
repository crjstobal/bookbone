import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { isoFromEpoch } from '../test/arbitraries/index.js';
import type { ClockPort } from '../ports/clock.js';
import type { EmailMessage, EmailPort } from '../ports/email.js';
import type { EngineConfig, HoldId, Instant } from '../types.js';
import { getAvailability } from './availability.js';
import { cancelHold, confirmHold, createHold, type HoldDeps } from './holds.js';

const OWNER = 'owner-secret';
const t = (v: string) => v as Instant;

// 2026-06-01 is a Monday; Madrid is UTC+2 in June, so 09:00 local = 07:00Z.
const START = '2026-06-01T07:00:00Z';
const NOW = '2026-05-01T00:00:00Z';

function config(over: Record<string, unknown> = {}): EngineConfig {
  const hours = [1, 2, 3, 4, 5].map((d) => ({
    dayOfWeek: d,
    startLocalTime: '09:00',
    endLocalTime: '11:00',
  }));
  return {
    businessTimeZone: 'Europe/Madrid',
    services: [
      { id: 'cut', durationMinutes: 30, bufferMinutes: 15, eligibleStaff: ['ana', 'bo'] },
      { id: 'dye', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['ana'] },
    ],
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
  const deps: HoldDeps = {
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

const holdReq = (over: Record<string, unknown> = {}) => ({
  serviceSequence: ['cut'],
  start: START,
  staffAssignments: ['ana'],
  customer: { name: 'Eva', email: 'eva@example.com' },
  idempotencyKey: 'k-hold-1',
  ...over,
});

const codeOf = (m: EmailMessage | undefined) =>
  /code is ([A-Z0-9]+)\./.exec(m?.body ?? '')?.[1] ?? '';

async function held(env: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
  const r = await createHold(env.deps, holdReq(over));
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return { id: r.value.holdId, code: codeOf(env.sent.at(-1)), expiresAt: r.value.expiresAt };
}

const conf = (id: string, over: Record<string, unknown> = {}) => ({
  holdId: id,
  idempotencyKey: `k-conf-${Math.random()}`,
  ...over,
});

describe('createHold', () => {
  it('creates a held hold, emails the code, and returns no secrets (Req 7.1-7.4, 7.13)', async () => {
    const env = await setup();
    const r = await createHold(env.deps, holdReq());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.status).toBe('held');
    expect(r.value.expiresAt).toBe('2026-05-01T00:15:00Z');
    expect(JSON.stringify(r.value)).not.toContain(codeOf(env.sent[0]));
    expect(env.sent).toHaveLength(1);
    const stored = await env.storage.getHold(r.value.holdId);
    expect(JSON.stringify(stored)).not.toContain(codeOf(env.sent[0]));
    // Blocks are claimed (duration + buffer).
    const blocks = await env.storage.listActiveBlocks('ana' as never, {
      start: t(START),
      end: t('2026-06-01T09:00:00Z'),
    });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.end).toBe('2026-06-01T07:45:00Z');
  });

  it('rejects an overlapping hold with SLOT_UNAVAILABLE and claims nothing (Req 7.5, 4.8)', async () => {
    const env = await setup();
    await held(env);
    const r = await createHold(
      env.deps,
      holdReq({
        idempotencyKey: 'k2',
        serviceSequence: ['dye', 'cut'],
        staffAssignments: ['ana', 'bo'],
        start: '2026-06-01T07:15:00Z',
      }),
    );
    expect(!r.ok && r.error.code).toBe('SLOT_UNAVAILABLE');
    const bo = await env.storage.listActiveBlocks('bo' as never, {
      start: t('2026-06-01T00:00:00Z'),
      end: t('2026-06-02T00:00:00Z'),
    });
    expect(bo).toHaveLength(0);
  });

  it('names the broken slot rule (Req 7.6)', async () => {
    const env = await setup({ holidays: [{ date: '2026-06-01' }] });
    const reason = async (over: Record<string, unknown>) => {
      const r = await createHold(
        env.deps,
        holdReq({ idempotencyKey: `k${Math.random()}`, ...over }),
      );
      return !r.ok ? (r.error.details?.reason ?? r.error.code) : 'ok';
    };
    expect(await reason({})).toBe('HOLIDAY');
    expect(await reason({ start: '2026-06-02T05:00:00Z' })).toBe('OUTSIDE_WORKING_HOURS');
    expect(await reason({ start: '2026-06-02T07:00:00Z', staffAssignments: ['zed'] })).toBe(
      'STAFF_NOT_ELIGIBLE',
    );
  });

  it('applies Time_Off', async () => {
    const env = await setup();
    await env.storage.putConfig(
      config({
        staff: [
          {
            id: 'ana',
            capacity: 1,
            workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '11:00' }],
            timeOff: [{ startDate: '2026-06-01', endDate: '2026-06-01' }],
          },
        ],
      }),
    );
    const r = await createHold(env.deps, holdReq());
    expect(!r.ok && r.error.details?.reason).toBe('TIME_OFF');
  });

  it('accepts start exactly at the lead time and rejects one second before (Req 6.4, 6.6)', async () => {
    const env = await setup({ minimumLeadTimeMinutes: 0 });
    env.setNow('2026-06-01T07:00:00Z');
    const ok1 = await createHold(env.deps, holdReq());
    expect(ok1.ok).toBe(true);
    env.setNow('2026-06-01T07:00:01Z');
    const r = await createHold(
      env.deps,
      holdReq({ idempotencyKey: 'k2', staffAssignments: ['bo'] }),
    );
    expect(!r.ok && r.error.code).toBe('INSUFFICIENT_LEAD_TIME');
  });

  it('releases the blocks and reports an email-delivery error when sending fails (Req 7.7)', async () => {
    const env = await setup({}, false);
    const r = await createHold(env.deps, holdReq());
    expect(!r.ok && r.error.details?.cause).toBe('email_delivery_failed');
    const blocks = await env.storage.listActiveBlocks('ana' as never, {
      start: t('2026-06-01T00:00:00Z'),
      end: t('2026-06-02T00:00:00Z'),
    });
    expect(blocks).toHaveLength(0);
  });

  it('replays the same key without a second hold or email, and rejects a changed payload (Req 7.11, 7.12)', async () => {
    const env = await setup();
    const a = await createHold(env.deps, holdReq());
    const b = await createHold(env.deps, holdReq());
    expect(a).toEqual(b);
    expect(env.sent).toHaveLength(1);
    const c = await createHold(env.deps, holdReq({ staffAssignments: ['bo'] }));
    expect(!c.ok && c.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('rejects nonexistent local times without side effects (Req 20.6)', async () => {
    const env = await setup({ businessTimeZone: 'Europe/Madrid' });
    const r = await createHold(env.deps, holdReq({ start: '2026-03-29T02:30' }));
    expect(!r.ok && r.error.code).toBe('LOCAL_TIME_NONEXISTENT');
    expect(env.sent).toHaveLength(0);
    expect(await env.storage.getIdempotencyRecord('k-hold-1' as never)).toBeUndefined();
  });

  it('fails with a clock error and no mutation when the clock throws (Req 17.6)', async () => {
    const env = await setup();
    const deps = { ...env.deps, clock: { now: () => Promise.reject(new Error('x')) } };
    const r = await createHold(deps, holdReq());
    expect(!r.ok && r.error.details?.cause).toBe('clock_failure');
    expect(env.sent).toHaveLength(0);
  });

  it('frees an expired hold lazily when another claim needs the slot (Req 10.1, 10.4)', async () => {
    const env = await setup();
    const h = await held(env);
    env.setNow(h.expiresAt);
    const r = await createHold(
      env.deps,
      holdReq({ idempotencyKey: 'k2', staffAssignments: ['ana'] }),
    );
    expect(r.ok).toBe(true);
    expect((await env.storage.getHold(h.id))?.status).toBe('expired');
  });
});

describe('confirmHold', () => {
  it('confirms with the code, keeps the blocks, issues a token once and sends one notice (Req 8.1, 8.10, 8.14, 8.15, 18.4, 18.7)', async () => {
    const env = await setup();
    const h = await held(env);
    const key = 'k-conf';
    const r = await confirmHold(
      env.deps,
      conf(h.id, { confirmationCode: h.code, idempotencyKey: key }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.status).toBe('confirmed');
    expect(r.value.managementToken?.length).toBeGreaterThanOrEqual(43);
    expect(env.sent).toHaveLength(2);
    const notice = env.sent[1]?.body ?? '';
    expect(notice).not.toContain(h.code);
    expect(notice).not.toContain(r.value.managementToken as string);
    const booking = await env.storage.getBooking(r.value.bookingId);
    expect(booking?.status).toBe('confirmed');
    expect(JSON.stringify(booking)).not.toContain(r.value.managementToken as string);
    const blocks = await env.storage.listActiveBlocks('ana' as never, {
      start: t(START),
      end: t('2026-06-01T09:00:00Z'),
    });
    expect(blocks).toHaveLength(1);

    // Replay: same result, no token, flagged, no new notice.
    const again = await confirmHold(
      env.deps,
      conf(h.id, { confirmationCode: h.code, idempotencyKey: key }),
    );
    expect(again.ok && again.value.managementToken).toBeUndefined();
    expect(again.ok && again.value.managementTokenAlreadyIssued).toBe(true);
    expect(env.sent).toHaveLength(2);

    // Code is invalidated (Req 8.7).
    const later = await confirmHold(env.deps, conf(h.id, { confirmationCode: h.code }));
    // The spent code no longer authorizes, so the status is not revealed (Req 8.3, 11.9).
    expect(!later.ok && later.error.code).toBe('UNAUTHORIZED');
    expect(!later.ok && later.error.details).toBeUndefined();
    // The owner may still learn the specific state.
    const owner = await confirmHold(env.deps, conf(h.id, { ownerCredential: OWNER }));
    expect(!owner.ok && owner.error.details?.status).toBe('confirmed');
  });

  it('does not reveal existence or status to callers without a valid owner credential (Req 8.3, 8.11)', async () => {
    const env = await setup();
    const real = await held(env);
    const wrong = { confirmationCode: 'WRONGCODE' };
    const onHeld = await confirmHold(env.deps, conf(real.id, wrong));
    const onUnknown = await confirmHold(env.deps, conf('nope', wrong));
    expect(!onUnknown.ok && onUnknown.error.code).toBe('UNAUTHORIZED');
    expect(!onUnknown.ok && onUnknown.error).toEqual(!onHeld.ok && onHeld.error);
    // Only the real hold counts the failed attempt.
    expect((await env.storage.getHold(real.id))?.failedAttempts).toBe(1);
    expect(await env.storage.getHold('nope' as HoldId)).toBeUndefined();

    // Wrong credential on a confirmed hold.
    await confirmHold(env.deps, conf(real.id, { confirmationCode: real.code }));
    for (const creds of [wrong, { ownerCredential: 'nope' }, {}]) {
      const r = await confirmHold(env.deps, conf(real.id, creds));
      expect(!r.ok && r.error).toEqual(!onHeld.ok && onHeld.error);
    }

    // A valid owner credential still gets the specific errors.
    const ownerUnknown = await confirmHold(env.deps, conf('nope', { ownerCredential: OWNER }));
    expect(!ownerUnknown.ok && ownerUnknown.error.details?.reason).toBe('HOLD_NOT_FOUND');
    const ownerDone = await confirmHold(env.deps, conf(real.id, { ownerCredential: OWNER }));
    expect(!ownerDone.ok && ownerDone.error.details?.reason).toBe('HOLD_NOT_HELD');
  });

  it('does not reveal expiry to a wrong code and never counts it (Req 8.5)', async () => {
    const env = await setup();
    const h = await held(env);
    env.setNow(h.expiresAt);
    const r = await confirmHold(env.deps, conf(h.id, { confirmationCode: 'WRONGCODE' }));
    expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
    expect((await env.storage.getHold(h.id))?.failedAttempts).toBe(0);
  });

  it('accepts a valid Owner_Credential and rejects a missing or wrong one (Req 8.2, 8.3, 9.2)', async () => {
    const env = await setup();
    const h = await held(env);
    const none = await confirmHold(env.deps, conf(h.id));
    expect(!none.ok && none.error.code).toBe('UNAUTHORIZED');
    const bad = await confirmHold(env.deps, conf(h.id, { ownerCredential: 'nope' }));
    expect(!bad.ok && bad.error.code).toBe('UNAUTHORIZED');
    expect((await env.storage.getHold(h.id))?.failedAttempts).toBe(0);
    const good = await confirmHold(env.deps, conf(h.id, { ownerCredential: OWNER }));
    expect(good.ok && good.value.status).toBe('confirmed');
  });

  it('counts wrong codes and blocks the correct code after the limit (Req 8.4, 8.6)', async () => {
    const env = await setup();
    const h = await held(env);
    for (let i = 1; i <= 3; i++) {
      const r = await confirmHold(env.deps, conf(h.id, { confirmationCode: 'WRONGCODE' }));
      expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
      expect((await env.storage.getHold(h.id as HoldId))?.failedAttempts).toBe(i);
    }
    const r = await confirmHold(env.deps, conf(h.id, { confirmationCode: h.code }));
    expect(!r.ok && r.error.code).toBe('ATTEMPT_LIMIT_REACHED');
    expect((await env.storage.getHold(h.id))?.status).toBe('held');
  });

  it('rejects at exactly the expiry instant without touching the counter (Req 8.5, 10.5, 10.6)', async () => {
    const env = await setup();
    const h = await held(env);
    env.setNow('2026-05-01T00:14:59Z');
    const early = await confirmHold(env.deps, conf(h.id, { confirmationCode: 'WRONGCODE' }));
    expect(!early.ok && early.error.code).toBe('UNAUTHORIZED');
    env.setNow(h.expiresAt);
    const r = await confirmHold(env.deps, conf(h.id, { confirmationCode: h.code }));
    expect(!r.ok && r.error.code).toBe('HOLD_EXPIRED');
    const stored = await env.storage.getHold(h.id);
    expect(stored?.status).toBe('expired');
    expect(stored?.failedAttempts).toBe(1);
    const again = await confirmHold(env.deps, conf(h.id, { confirmationCode: h.code }));
    expect(!again.ok && again.error.code).toBe('HOLD_EXPIRED');
    const blocks = await env.storage.listActiveBlocks('ana' as never, {
      start: t(START),
      end: t('2026-06-01T09:00:00Z'),
    });
    expect(blocks).toHaveLength(0);
  });

  it('reports a missing hold (Req 8.11)', async () => {
    const env = await setup();
    const r = await confirmHold(env.deps, conf('nope', { ownerCredential: OWNER }));
    expect(!r.ok && r.error.details?.reason).toBe('HOLD_NOT_FOUND');
  });
});

describe('cancelHold', () => {
  const cancelReq = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    idempotencyKey: `k-can-${Math.random()}`,
    ...over,
  });

  it('cancels with the code, frees the slot and invalidates the code (Req 11.2)', async () => {
    const env = await setup();
    const h = await held(env);
    const r = await cancelHold(env.deps, cancelReq(h.id, { confirmationCode: h.code }));
    expect(r.ok && r.value.status).toBe('cancelled');
    const avail = await getAvailability(
      { storage: env.storage, clock: env.deps.clock },
      {
        serviceSequence: ['cut'],
        startDate: '2026-06-01',
        endDate: '2026-06-01',
        staffMemberId: 'ana',
      },
    );
    expect(avail.ok && avail.value.some((s) => s.start === START)).toBe(true);
    const c = await confirmHold(env.deps, conf(h.id, { confirmationCode: h.code }));
    expect(c.ok).toBe(false);
  });

  it('rejects a Management_Token and counts wrong codes (Req 11.9, 11.10)', async () => {
    const env = await setup();
    const h = await held(env);
    const tok = await cancelHold(env.deps, cancelReq(h.id, { managementToken: 'abc' }));
    expect(!tok.ok && tok.error.code).toBe('UNAUTHORIZED');
    const bad = await cancelHold(env.deps, cancelReq(h.id, { confirmationCode: 'WRONGCODE' }));
    expect(!bad.ok && bad.error.code).toBe('UNAUTHORIZED');
    expect((await env.storage.getHold(h.id))?.failedAttempts).toBe(1);
    expect((await env.storage.getHold(h.id))?.status).toBe('held');
  });

  it('accepts the Owner_Credential', async () => {
    const env = await setup();
    const h = await held(env);
    const r = await cancelHold(env.deps, cancelReq(h.id, { ownerCredential: OWNER }));
    expect(r.ok).toBe(true);
  });
});

describe('Property 5: An unconfirmed hold never counts as a booking; an expired hold frees the slot', () => {
  // Feature: booking-engine-core, Property 5: An unconfirmed hold never counts as a booking; an expired hold frees the slot
  // **Validates: Requirements 7.1, 7.9, 8.1, 8.7, 8.10, 10.1, 10.3, 10.4, 10.5, 10.6**
  const NOW_SEC = Date.parse(NOW) / 1000;
  const HOLD_SEC = 15 * 60;
  const WINDOW = { start: t('2026-06-01T00:00:00Z'), end: t('2026-06-02T00:00:00Z') };
  const avail = (env: Awaited<ReturnType<typeof setup>>) =>
    getAvailability(
      { storage: env.storage, clock: env.deps.clock },
      {
        serviceSequence: ['cut'],
        startDate: '2026-06-01',
        endDate: '2026-06-01',
        staffMemberId: 'ana',
      },
    );

  // createdOffset: when the hold is created; delta: observation instant relative to expiry,
  // biased to include the exact-expiry instant (0) and its neighbours.
  const scenario = fc.record({
    createdOffset: fc.integer({ min: 0, max: 1_000_000 }),
    delta: fc.oneof(
      fc.constantFrom(-1, 0, 1),
      fc.integer({ min: -HOLD_SEC, max: -1 }),
      fc.integer({ min: 0, max: 100_000 }),
    ),
    viaOwner: fc.boolean(),
  });

  it('holds count only until expiry; confirmation is single-shot (Req 7.1, 7.9, 8.1, 8.7, 8.10, 10.1, 10.3-10.6)', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ createdOffset, delta, viaOwner }) => {
        const env = await setup();
        const created = NOW_SEC + createdOffset;
        env.setNow(isoFromEpoch(created));
        const h = await held(env);
        expect(h.expiresAt).toBe(isoFromEpoch(created + HOLD_SEC));
        const observe = isoFromEpoch(created + HOLD_SEC + delta);
        env.setNow(observe);
        const creds = viaOwner ? { ownerCredential: OWNER } : { confirmationCode: h.code };

        if (delta < 0) {
          // Unexpired: blocks the slot, no Booking exists, still held.
          const a = await avail(env);
          expect(a.ok && a.value.some((s) => s.start === START)).toBe(false);
          expect((await env.storage.getBooking(h.id as never)) === undefined).toBe(true);
          expect((await env.storage.getHold(h.id))?.status).toBe('held');
          const before = await env.storage.listActiveBlocks('ana' as never, WINDOW);

          const r = await confirmHold(env.deps, conf(h.id, creds));
          expect(r.ok && r.value.status).toBe('confirmed');
          if (!r.ok) return;
          // Same blocks, no new claim.
          expect(await env.storage.listActiveBlocks('ana' as never, WINDOW)).toEqual(before);
          expect((await env.storage.getBooking(r.value.bookingId))?.status).toBe('confirmed');
          expect((await env.storage.getHold(h.id))?.status).toBe('confirmed');
          // Second confirmation after success is rejected and changes nothing.
          const second = await confirmHold(env.deps, conf(h.id, creds));
          // Only the owner learns the status; a spent code gets UNAUTHORIZED.
          if (viaOwner) expect(!second.ok && second.error.details?.status).toBe('confirmed');
          else expect(!second.ok && second.error.code).toBe('UNAUTHORIZED');
          expect(await env.storage.listActiveBlocks('ana' as never, WINDOW)).toEqual(before);
        } else {
          // At or after the expiry instant: confirmation is rejected, nothing is created.
          const r = await confirmHold(env.deps, conf(h.id, creds));
          expect(!r.ok && r.error.code).toBe('HOLD_EXPIRED');
          expect((await env.storage.getHold(h.id))?.status).toBe('expired');
          expect((await env.storage.getBooking(h.id as never)) === undefined).toBe(true);
          expect(await env.storage.listActiveBlocks('ana' as never, WINDOW)).toHaveLength(0);
          // Repeating keeps it expired.
          const again = await confirmHold(env.deps, conf(h.id, creds));
          expect(!again.ok && again.error.code).toBe('HOLD_EXPIRED');
          // The slot is immediately claimable by a new request.
          const next = await createHold(env.deps, holdReq({ idempotencyKey: 'k-next' }));
          expect(next.ok).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
