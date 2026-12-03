import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import type { ClockPort } from '../ports/clock.js';
import type { EmailMessage, EmailPort } from '../ports/email.js';
import type { BookingId, EngineConfig, HoldId, Instant, StaffMemberId } from '../types.js';
import { type BookingDeps, bookDirect, cancelBooking, reschedule } from './bookings.js';
import { cancelHold, confirmHold, createHold } from './holds.js';

// Feature: booking-engine-core, Property 8: Authorization gate accepts exactly the right credential kind
// **Validates: Requirements 8.2, 8.3, 8.4, 8.6, 9.2, 9.3, 11.8, 11.9, 11.10, 12.8, 12.9**

const OWNER = 'owner-secret';
const NOW = '2026-05-01T00:00:00Z' as Instant;
// 2026-06-01 is a Monday; Madrid is UTC+2 in June, so 09:00 local = 07:00Z.
const START = '2026-06-01T07:00:00Z';
const WINDOW = { start: '2026-06-01T00:00:00Z' as Instant, end: '2026-06-02T00:00:00Z' as Instant };

function config(): EngineConfig {
  const hours = [1, 2, 3, 4, 5].map((d) => ({
    dayOfWeek: d,
    startLocalTime: '09:00',
    endLocalTime: '12:00',
  }));
  return {
    businessTimeZone: 'Europe/Madrid',
    services: [{ id: 'cut', durationMinutes: 60, bufferMinutes: 0, eligibleStaff: ['ana'] }],
    staff: [{ id: 'ana', capacity: 1, workingHours: hours, timeOff: [] }],
    holidays: [],
    minimumLeadTimeMinutes: 60,
    holdDurationMinutes: 15,
    maxConfirmationAttempts: 5,
    idempotencyKeyRetentionMinutes: 60,
  } as unknown as EngineConfig;
}

async function setup() {
  const clock: ClockPort = { now: () => Promise.resolve(NOW) };
  const storage = new MemoryStorageAdapter({ clock });
  await storage.putConfig(config());
  const sent: EmailMessage[] = [];
  const email: EmailPort = {
    send: (m) => {
      sent.push(m);
      return Promise.resolve({ delivered: true });
    },
  };
  const deps: BookingDeps = { storage, clock, email, ownerCredential: OWNER };
  return { deps, storage, sent };
}
type Env = Awaited<ReturnType<typeof setup>>;

let n = 0;
const key = () => `auth-${++n}`;
const customer = { name: 'Eva', email: 'eva@example.com' };

async function newHold(env: Env) {
  const r = await createHold(env.deps, {
    serviceSequence: ['cut'],
    start: START,
    staffAssignments: ['ana'],
    customer,
    idempotencyKey: key(),
  });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  const code = /code is ([A-Z0-9]+)\./.exec(env.sent.at(-1)?.body ?? '')?.[1] ?? '';
  return { id: r.value.holdId as string, code };
}

async function newBooking(env: Env) {
  const r = await bookDirect(env.deps, {
    ownerCredential: OWNER,
    serviceSequence: ['cut'],
    start: START,
    staffAssignments: ['ana'],
    customer,
    idempotencyKey: key(),
  });
  if (!r.ok || r.value.managementToken === undefined) throw new Error(JSON.stringify(r));
  return { id: r.value.bookingId as string, token: r.value.managementToken };
}

const blocks = (env: Env) => env.storage.listActiveBlocks('ana' as StaffMemberId, WINDOW);

// A presented credential: absent, correct, or wrong (a different alphanumeric string).
type Kind = 'absent' | 'right' | 'wrong';
const kindArb: fc.Arbitrary<Kind> = fc.constantFrom('absent', 'right', 'wrong');
const wrongArb = fc.stringMatching(/^[A-Za-z0-9]{8,32}$/);

const present = (kind: Kind, right: string, wrong: string): string | undefined =>
  kind === 'absent' ? undefined : kind === 'right' ? right : wrong === right ? `${wrong}x` : wrong;

const scenario = fc.record({
  code: kindArb,
  owner: kindArb,
  token: kindArb,
  wrongCode: wrongArb,
  wrongOwner: wrongArb,
  wrongToken: wrongArb,
});

const clean = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

describe('Property 8: Authorization gate accepts exactly the right credential kind', () => {
  it('confirmHold accepts only the correct code or the Owner_Credential', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const env = await setup();
        const { id, code } = await newHold(env);
        const creds = clean({
          confirmationCode: present(s.code, code, s.wrongCode),
          ownerCredential: present(s.owner, OWNER, s.wrongOwner),
        });
        const r = await confirmHold(env.deps, { holdId: id, idempotencyKey: key(), ...creds });
        const hold = await env.storage.getHold(id as HoldId);

        if (s.owner === 'right' || s.code === 'right') {
          expect(r.ok).toBe(true);
          expect(hold?.status).toBe('confirmed');
          expect(await blocks(env)).toHaveLength(1);
        } else {
          expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
          expect(hold?.status).toBe('held');
          expect(await env.storage.getBooking(id as BookingId)).toBeUndefined();
          expect(await blocks(env)).toHaveLength(1);
          // Only a wrong Confirmation_Code counts against the attempt limit.
          expect(hold?.failedAttempts).toBe(s.code === 'wrong' ? 1 : 0);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('cancelHold accepts the code or Owner_Credential and rejects any Management_Token', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const env = await setup();
        const { id, code } = await newHold(env);
        const creds = clean({
          confirmationCode: present(s.code, code, s.wrongCode),
          ownerCredential: present(s.owner, OWNER, s.wrongOwner),
          managementToken: present(s.token, 'any-token-value', s.wrongToken),
        });
        const r = await cancelHold(env.deps, { id, idempotencyKey: key(), ...creds });
        const hold = await env.storage.getHold(id as HoldId);

        const accepted = s.token === 'absent' && (s.owner === 'right' || s.code === 'right');
        if (accepted) {
          expect(r.ok).toBe(true);
          expect(hold?.status).toBe('cancelled');
          expect(await blocks(env)).toHaveLength(0);
        } else {
          expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
          expect(hold?.status).toBe('held');
          expect(await blocks(env)).toHaveLength(1);
          if (s.token !== 'absent') {
            expect(hold?.failedAttempts).toBe(0);
          } else {
            expect(hold?.failedAttempts).toBe(s.code === 'wrong' ? 1 : 0);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('cancelBooking and reschedule accept only the Management_Token or Owner_Credential', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('cancel', 'reschedule'), scenario, async (op, s) => {
        const env = await setup();
        const { id, token } = await newBooking(env);
        const creds = clean({
          confirmationCode: present(s.code, 'ABCD2345', s.wrongCode),
          ownerCredential: present(s.owner, OWNER, s.wrongOwner),
          managementToken: present(s.token, token, s.wrongToken),
        });
        const r =
          op === 'cancel'
            ? await cancelBooking(env.deps, { id, idempotencyKey: key(), ...creds })
            : await reschedule(env.deps, {
                bookingId: id,
                newStart: '2026-06-01T09:00:00Z',
                idempotencyKey: key(),
                ...creds,
              });
        const booking = await env.storage.getBooking(id as BookingId);

        // A Confirmation_Code never authorizes a Booking operation, and blocks the token.
        const accepted = s.owner === 'right' || (s.token === 'right' && s.code === 'absent');
        if (accepted) {
          expect(r.ok).toBe(true);
          expect(booking?.status).toBe(op === 'cancel' ? 'cancelled' : 'confirmed');
        } else {
          expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
          // No status or other detail is revealed.
          expect(!r.ok && r.error.details).toBeUndefined();
          expect(booking?.status).toBe('confirmed');
          expect(booking?.blocks[0]?.start).toBe(START);
          const active = await blocks(env);
          expect(active).toHaveLength(1);
          expect(active[0]?.start).toBe(START);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('bookDirect accepts only the Owner_Credential and changes nothing otherwise', async () => {
    await fc.assert(
      fc.asyncProperty(kindArb, wrongArb, async (kind, wrong) => {
        const env = await setup();
        const r = await bookDirect(env.deps, {
          ...clean({ ownerCredential: present(kind, OWNER, wrong) }),
          serviceSequence: ['cut'],
          start: START,
          staffAssignments: ['ana'],
          customer,
          idempotencyKey: key(),
        });
        if (kind === 'right') {
          expect(r.ok).toBe(true);
          expect(await blocks(env)).toHaveLength(1);
        } else {
          expect(!r.ok && r.error.code).toBe('UNAUTHORIZED');
          expect(await blocks(env)).toHaveLength(0);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('a Management_Token for a Booking never cancels a Hold id, and a code never cancels a Booking', async () => {
    const env = await setup();
    const { id, token } = await newBooking(env);
    const viaHold = await cancelHold(env.deps, {
      id,
      managementToken: token,
      idempotencyKey: key(),
    });
    expect(!viaHold.ok && viaHold.error.code).toBe('UNAUTHORIZED');
    expect((await env.storage.getBooking(id as BookingId))?.status).toBe('confirmed');
  });
});
