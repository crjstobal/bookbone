// Cross-module test: Owner_Tools gated by the Owner_Key, through the in-process MCP server.
// Validates: Requirements 7.1, 7.2, 7.4, 7.5, 7.6, 7.7, 7.8, 7.10, 7.11, 11.9
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TEST_CUSTOMER,
  createTestPair,
  getSlots,
  latestConfirmationCode,
  stringField,
} from './helpers.js';
import type { SlotOut, TestPair } from './helpers.js';

const OWNER_KEY = 'owner-tools-key-7c1d93ab4e';
const WRONG_KEY = 'owner-tools-wrong-key-00ff';
const SERVICE = 'mens-cut';
const RANGE = { serviceSequence: [SERVICE], startDate: '2026-12-09', endDate: '2026-12-09' };
const OWNER_TOOLS = [
  'book_as_owner',
  'confirm_hold_as_owner',
  'cancel_as_owner',
  'reschedule_as_owner',
];
const PUBLIC_TOOLS = [
  'list_services',
  'get_availability',
  'create_booking',
  'confirm_booking',
  'cancel_booking',
  'reschedule_booking',
];

describe('owner tools', () => {
  let pair: TestPair | undefined;
  let stderrLines: string[] = [];

  async function setup(ownerKey?: string): Promise<TestPair> {
    stderrLines = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stderrLines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stderr.write);
    const p = await createTestPair(ownerKey === undefined ? {} : { ownerKey });
    pair = p;
    return p;
  }

  function bookArgs(slot: SlotOut, key: string, ownerKey: string = OWNER_KEY) {
    return {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      idempotencyKey: key,
      ownerKey,
    };
  }

  async function firstSlots(p: TestPair, count: number): Promise<SlotOut[]> {
    const slots = await getSlots(p, { ...RANGE, limit: 200 });
    expect(slots.length).toBeGreaterThanOrEqual(count);
    return slots;
  }

  /** Picks `count` slots at least an hour apart so they never collide on one staff member. */
  function spread(slots: SlotOut[], count: number): SlotOut[] {
    const picked: SlotOut[] = [];
    for (const s of slots) {
      const last = picked[picked.length - 1];
      if (last === undefined || Date.parse(s.start) - Date.parse(last.start) >= 3_600_000) {
        picked.push(s);
      }
    }
    expect(picked.length).toBeGreaterThanOrEqual(count);
    return picked;
  }

  afterEach(async () => {
    await pair?.close();
    pair = undefined;
    vi.restoreAllMocks();
  });

  it('lists no Owner_Tool without a key, and every Public_Tool still works', async () => {
    const p = await setup();
    const names = await p.listToolNames();
    for (const t of OWNER_TOOLS) expect(names).not.toContain(t);
    for (const t of PUBLIC_TOOLS) expect(names).toContain(t);

    expect((await p.call('list_services', {})).isError).toBe(false);
    const slots = await firstSlots(p, 1);
    const slot = slots[0] as SlotOut;
    const hold = await p.call('create_booking', {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      idempotencyKey: 'owner-none-create-1',
    });
    expect(hold.isError).toBe(false);
    expect(hold.data['status']).toBe('held');
  });

  it('lists the four Owner_Tools when a key is configured', async () => {
    const p = await setup(OWNER_KEY);
    const names = await p.listToolNames();
    for (const t of [...OWNER_TOOLS, ...PUBLIC_TOOLS]) expect(names).toContain(t);
  });

  it('returns UNAUTHORIZED for a wrong key and reveals nothing about the identifier', async () => {
    const p = await setup(OWNER_KEY);
    const slots = spread(await firstSlots(p, 3), 3);
    const slot = slots[0] as SlotOut;

    const hold = await p.call('create_booking', {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      idempotencyKey: 'owner-wrong-hold-1',
    });
    const holdId = stringField(hold.data, 'holdId');

    const wrongBook = await p.call(
      'book_as_owner',
      bookArgs(slots[1] as SlotOut, 'wb-1', WRONG_KEY),
    );
    expect(wrongBook.isError).toBe(true);
    expect(wrongBook.data['code']).toBe('UNAUTHORIZED');

    // A held hold and a confirmed booking produce the same answer: the status is not revealed.
    const booked = await p.call(
      'book_as_owner',
      bookArgs(slots[1] as SlotOut, 'wrong-confirmed-1'),
    );
    const bookingId = stringField(booked.data, 'bookingId');
    const heldOut = await p.call('cancel_as_owner', {
      id: holdId,
      ownerKey: WRONG_KEY,
      idempotencyKey: 'wrong-cancel-held',
    });
    const confirmedOut = await p.call('cancel_as_owner', {
      id: bookingId,
      ownerKey: WRONG_KEY,
      idempotencyKey: 'wrong-cancel-confirmed',
    });
    expect(heldOut.isError).toBe(true);
    expect(heldOut.data['code']).toBe('UNAUTHORIZED');
    expect(confirmedOut.isError).toBe(true);
    expect(confirmedOut.data['code']).toBe('UNAUTHORIZED');
    expect(heldOut.data).toEqual(confirmedOut.data);
    expect(heldOut.serialized).not.toContain(holdId);
    expect(confirmedOut.serialized).not.toContain(bookingId);

    const wrongResched = await p.call('reschedule_as_owner', {
      bookingId,
      newStart: (slots[1] as SlotOut).start,
      ownerKey: WRONG_KEY,
      idempotencyKey: 'wrong-resched-1',
    });
    expect(wrongResched.data['code']).toBe('UNAUTHORIZED');

    // The hold is untouched: it still blocks the slot.
    const after = await getSlots(p, { ...RANGE, limit: 200 });
    expect(after.map((s) => s.start)).not.toContain(slot.start);
  });

  it('confirm_hold_as_owner with a wrong key does not reveal that a hold is confirmed', async () => {
    const p = await setup(OWNER_KEY);
    const slot = spread(await firstSlots(p, 1), 1)[0] as SlotOut;
    const hold = await p.call('create_booking', {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      idempotencyKey: 'owner-wrong-hold-2',
    });
    const holdId = stringField(hold.data, 'holdId');
    const confirmed = await p.call('confirm_booking', {
      holdId,
      confirmationCode: latestConfirmationCode(p.captured),
      idempotencyKey: 'owner-wrong-confirm-2',
    });
    expect(confirmed.isError).toBe(false);

    const out = await p.call('confirm_hold_as_owner', {
      holdId,
      ownerKey: WRONG_KEY,
      idempotencyKey: 'owner-wrong-confirm-3',
    });
    expect(out.isError).toBe(true);
    expect(out.data['code']).toBe('UNAUTHORIZED');

    // An unknown id with a wrong key looks the same.
    const unknown = await p.call('confirm_hold_as_owner', {
      holdId: 'no-such-hold',
      ownerKey: WRONG_KEY,
      idempotencyKey: 'owner-wrong-confirm-4',
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.data['code']).toBe('UNAUTHORIZED');
  });

  it('books directly with the right key and shows the Management_Token only in that response', async () => {
    const p = await setup(OWNER_KEY);
    const slot = (await firstSlots(p, 1))[0] as SlotOut;

    const booked = await p.call('book_as_owner', bookArgs(slot, 'owner-book-1'));
    expect(booked.isError).toBe(false);
    expect(booked.data['status']).toBe('confirmed');
    const bookingId = stringField(booked.data, 'bookingId');
    const token = stringField(booked.data, 'managementToken');
    expect(token).not.toBe('');
    expect(stringField(booked.data, 'businessTimeZone')).toBe('Europe/Madrid');

    // No code was needed, and the slot is taken.
    const after = await getSlots(p, { ...RANGE, limit: 200 });
    expect(
      after.some(
        (s) => s.start === slot.start && s.staffAssignments[0] === slot.staffAssignments[0],
      ),
    ).toBe(false);

    // The token appears in no later result.
    const repeat = await p.call('book_as_owner', bookArgs(slot, 'owner-book-1'));
    expect(repeat.serialized).not.toContain(token);
    const cancelled = await p.call('cancel_as_owner', {
      id: bookingId,
      ownerKey: OWNER_KEY,
      idempotencyKey: 'owner-book-cancel-1',
    });
    expect(cancelled.serialized).not.toContain(token);
  });

  it('confirms a hold with confirm_hold_as_owner', async () => {
    const p = await setup(OWNER_KEY);
    const slot = (await firstSlots(p, 1))[0] as SlotOut;
    const hold = await p.call('create_booking', {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      idempotencyKey: 'owner-confirm-hold-1',
    });
    const holdId = stringField(hold.data, 'holdId');

    const confirmed = await p.call('confirm_hold_as_owner', {
      holdId,
      ownerKey: OWNER_KEY,
      idempotencyKey: 'owner-confirm-1',
    });
    expect(confirmed.isError).toBe(false);
    expect(confirmed.data['status']).toBe('confirmed');
    expect(stringField(confirmed.data, 'bookingId')).not.toBe('');
    expect(stringField(confirmed.data, 'managementToken')).not.toBe('');
  });

  it('cancels and reschedules as owner, freeing and taking the slots', async () => {
    const p = await setup(OWNER_KEY);
    const slots = await firstSlots(p, 3);
    const a = slots[0] as SlotOut;
    const b = slots.find((s) => s.start !== a.start) as SlotOut;

    const booked = await p.call('book_as_owner', bookArgs(a, 'owner-rs-book-1'));
    const bookingId = stringField(booked.data, 'bookingId');

    const moved = await p.call('reschedule_as_owner', {
      bookingId,
      newStart: b.start,
      staffAssignments: [b.staffAssignments[0]],
      ownerKey: OWNER_KEY,
      idempotencyKey: 'owner-rs-move-1',
    });
    expect(moved.isError).toBe(false);
    expect(moved.data['status']).toBe('confirmed');
    expect(moved.data['start']).toBe(b.start);
    expect(moved.data['end']).toBe(b.end);

    const cancelled = await p.call('cancel_as_owner', {
      id: bookingId,
      ownerKey: OWNER_KEY,
      idempotencyKey: 'owner-rs-cancel-1',
    });
    expect(cancelled.isError).toBe(false);
    expect(cancelled.data['status']).toBe('cancelled');

    const after = await getSlots(p, { ...RANGE, limit: 200 });
    const keys = after.map((s) => `${s.start}|${s.staffAssignments.join(',')}`);
    expect(keys).toContain(`${a.start}|${a.staffAssignments.join(',')}`);
    expect(keys).toContain(`${b.start}|${b.staffAssignments.join(',')}`);
  });

  it('returns SLOT_UNAVAILABLE with alternatives when book_as_owner hits a taken slot', async () => {
    const p = await setup(OWNER_KEY);
    const slot = (await firstSlots(p, 1))[0] as SlotOut;

    const first = await p.call('book_as_owner', bookArgs(slot, 'owner-taken-1'));
    expect(first.isError).toBe(false);

    const second = await p.call('book_as_owner', bookArgs(slot, 'owner-taken-2'));
    expect(second.isError).toBe(true);
    expect(second.data['code']).toBe('SLOT_UNAVAILABLE');
    const alternatives = second.data['alternatives'];
    expect(Array.isArray(alternatives)).toBe(true);
    expect((alternatives as unknown[]).length).toBeGreaterThan(0);
    expect((alternatives as unknown[]).length).toBeLessThanOrEqual(5);
  });

  it('never exposes the Owner_Key in a result, a description or a log line', async () => {
    const p = await setup(OWNER_KEY);
    const slots = await firstSlots(p, 2);
    const results = [];

    results.push(await p.call('book_as_owner', bookArgs(slots[0] as SlotOut, 'owner-secret-1')));
    results.push(await p.call('book_as_owner', bookArgs(slots[0] as SlotOut, 'owner-secret-2')));
    results.push(
      await p.call('book_as_owner', bookArgs(slots[1] as SlotOut, 'owner-secret-3', WRONG_KEY)),
    );
    results.push(
      await p.call('cancel_as_owner', {
        id: 'no-such-id',
        ownerKey: WRONG_KEY,
        idempotencyKey: 'owner-secret-4',
      }),
    );
    results.push(
      await p.call('confirm_hold_as_owner', {
        holdId: 'no-such-id',
        ownerKey: OWNER_KEY,
        idempotencyKey: 'owner-secret-5',
      }),
    );
    // An invalid call that echoes nothing back from the secret.
    results.push(await p.call('cancel_as_owner', { ownerKey: OWNER_KEY, bogus: 1 }));

    for (const r of results) {
      expect(r.serialized).not.toContain(OWNER_KEY);
      expect(r.serialized).not.toContain(WRONG_KEY);
    }

    const listed = await p.client.listTools();
    expect(JSON.stringify(listed)).not.toContain(OWNER_KEY);

    const logText = stderrLines.join('');
    expect(logText).not.toBe('');
    expect(logText).not.toContain(OWNER_KEY);
    expect(logText).not.toContain(WRONG_KEY);
  });
});
