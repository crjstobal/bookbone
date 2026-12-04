// Task 9.2: a full customer journey through the real server and client over InMemoryTransport.
import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_CUSTOMER,
  createTestPair,
  getSlots,
  latestConfirmationCode,
  stringField,
} from './helpers.js';
import type { SlotOut, TestPair, ToolCallOutcome } from './helpers.js';

const OWNER_KEY = 'journey-owner-key-5f3a9c71';
const DAY = { startDate: '2026-12-09', endDate: '2026-12-09' } as const;
const SERVICE = ['mens-cut'];

const slotKey = (s: SlotOut): string => `${s.start}|${s.staffAssignments.join(',')}`;

describe('in-process customer journey', () => {
  let pair: TestPair | undefined;

  afterEach(async () => {
    await pair?.close();
    pair = undefined;
  });

  it('runs list, availability, hold, confirm, reschedule, cancel and frees the slot', async () => {
    const p = await createTestPair({ ownerKey: OWNER_KEY });
    pair = p;
    const results: ToolCallOutcome[] = [];
    const call = async (name: string, args: Record<string, unknown>): Promise<ToolCallOutcome> => {
      const out = await p.call(name, args);
      results.push(out);
      return out;
    };

    const services = await call('list_services', {});
    expect(services.isError).toBe(false);
    expect(services.data['businessTimeZone']).toBe('Europe/Madrid');
    const serviceIds = (services.data['services'] as { id: string }[]).map((s) => s.id);
    expect(serviceIds).toContain('mens-cut');

    const before = await getSlots(p, { serviceSequence: SERVICE, ...DAY, limit: 200 });
    expect(before.length).toBeGreaterThan(2);
    const original = before[0] as SlotOut;
    const target = before.find((s) => s.start !== original.start) as SlotOut;
    expect(target).toBeDefined();

    const hold = await call('create_booking', {
      serviceSequence: SERVICE,
      start: original.start,
      staffAssignments: original.staffAssignments,
      customer: TEST_CUSTOMER,
      idempotencyKey: 'journey-create-0001',
    });
    expect(hold.isError).toBe(false);
    expect(hold.data['status']).toBe('held');
    expect(hold.data['businessTimeZone']).toBe('Europe/Madrid');
    expect(typeof hold.data['nextStep']).toBe('string');
    expect(stringField(hold.data, 'nextStep')).not.toBe('');
    const holdId = stringField(hold.data, 'holdId');

    const code = latestConfirmationCode(p.captured);

    // A wrong code is rejected with guidance and does not confirm.
    const wrong = await call('confirm_booking', {
      holdId,
      confirmationCode: code === 'WRONGCODE1' ? 'WRONGCODE2' : 'WRONGCODE1',
      idempotencyKey: 'journey-confirm-wrong',
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.data['code']).toBe('UNAUTHORIZED');
    expect(typeof wrong.data['nextStep']).toBe('string');

    const confirmArgs = {
      holdId,
      confirmationCode: code,
      idempotencyKey: 'journey-confirm-0001',
    };
    const confirmed = await call('confirm_booking', confirmArgs);
    expect(confirmed.isError).toBe(false);
    expect(confirmed.data['status']).toBe('confirmed');
    const bookingId = stringField(confirmed.data, 'bookingId');
    const token = stringField(confirmed.data, 'managementToken');
    expect(token).not.toBe('');

    // Repeating the same confirmation does not reveal the token again.
    const repeat = await call('confirm_booking', confirmArgs);
    expect(repeat.isError).toBe(false);
    expect(repeat.data['managementTokenAlreadyIssued']).toBe(true);
    expect(repeat.data['managementToken']).toBeUndefined();
    expect(repeat.serialized).not.toContain(token);

    // While booked, the original slot is gone for that staff member.
    const during = await getSlots(p, { serviceSequence: SERVICE, ...DAY, limit: 200 });
    expect(during.map(slotKey)).not.toContain(slotKey(original));

    const moved = await call('reschedule_booking', {
      bookingId,
      newStart: target.start,
      staffAssignments: target.staffAssignments,
      managementToken: token,
      idempotencyKey: 'journey-reschedule-0001',
    });
    expect(moved.isError).toBe(false);
    expect(moved.data['status']).toBe('confirmed');
    expect(moved.data['start']).toBe(target.start);
    // `end` excludes the 5 minute buffer: it is start plus 15 minutes and equals the slot end.
    expect(Date.parse(stringField(moved.data, 'end')) - Date.parse(target.start)).toBe(15 * 60_000);
    expect(moved.data['end']).toBe(target.end);
    expect(moved.data['managementToken']).toBeUndefined();

    // The original slot is free again after the move.
    const afterMove = await getSlots(p, { serviceSequence: SERVICE, ...DAY, limit: 200 });
    expect(afterMove.map(slotKey)).toContain(slotKey(original));
    expect(afterMove.map(slotKey)).not.toContain(slotKey(target));

    const cancelled = await call('cancel_booking', {
      id: bookingId,
      managementToken: token,
      idempotencyKey: 'journey-cancel-0001',
    });
    expect(cancelled.isError).toBe(false);
    expect(cancelled.data['status']).toBe('cancelled');

    const after = await getSlots(p, { serviceSequence: SERVICE, ...DAY, limit: 200 });
    expect(after.map(slotKey)).toContain(slotKey(target));
    expect(after.map(slotKey)).toEqual(before.map(slotKey));

    // Secrets: the code and the owner key never appear in any tool result.
    for (const r of results) {
      expect(r.serialized).not.toContain(code);
      expect(r.serialized).not.toContain(OWNER_KEY);
    }
    // The management token appears only in the first confirming result.
    for (const r of results) {
      if (r === confirmed) continue;
      expect(r.serialized).not.toContain(token);
    }
    expect(confirmed.serialized).toContain(token);
  });
});
