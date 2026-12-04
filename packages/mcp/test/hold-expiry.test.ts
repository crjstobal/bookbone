// Hold expiry through the MCP surface. The test clock moves past `holdDurationMinutes`; the Hold
// can no longer be confirmed, its slot is offered again, and a new Hold for it succeeds.
import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_CUSTOMER,
  createTestPair,
  getSlots,
  latestConfirmationCode,
  stringField,
} from './helpers.js';
import type { TestPair } from './helpers.js';

const SERVICE = 'mens-cut';
// The demo clock is Monday 2026-12-07; the shop is open on Wednesday.
const DAY = '2026-12-09';

describe('hold expiry', () => {
  let pair: TestPair | undefined;

  afterEach(async () => {
    await pair?.close();
    pair = undefined;
  });

  it('expires a Hold, frees its slot and lets a later create_booking succeed', async () => {
    pair = await createTestPair();
    const slots = await getSlots(pair, {
      serviceSequence: [SERVICE],
      startDate: DAY,
      endDate: DAY,
    });
    const slot = slots[0];
    if (slot === undefined) throw new Error('test setup: no slot offered');
    const staff = slot.staffAssignments[0];
    if (staff === undefined) throw new Error('test setup: slot has no staff');

    // Pin the slot to one staff member so "offered again" means exactly this slot and staff.
    const booking = (idempotencyKey: string): Record<string, unknown> => ({
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [staff],
      customer: TEST_CUSTOMER,
      idempotencyKey,
    });
    const offered = async (): Promise<boolean> =>
      (
        await getSlots(pair as TestPair, {
          serviceSequence: [SERVICE],
          startDate: DAY,
          endDate: DAY,
          staffMemberId: staff,
        })
      ).some((s) => s.start === slot.start);

    expect(await offered()).toBe(true);

    const created = await pair.call('create_booking', booking('expiry-create-1'));
    expect(created.isError).toBe(false);
    expect(created.data['status']).toBe('held');
    const holdId = stringField(created.data, 'holdId');
    const code = latestConfirmationCode(pair.captured);
    expect(await offered()).toBe(false);

    // holdDurationMinutes is 15 in the barbershop config: move 16 minutes ahead.
    pair.clock.advance(16 * 60);

    const confirmed = await pair.call('confirm_booking', {
      holdId,
      confirmationCode: code,
      idempotencyKey: 'expiry-confirm-1',
    });
    expect(confirmed.isError).toBe(true);
    expect(confirmed.data['code']).toBe('HOLD_EXPIRED');
    const nextStep = stringField(confirmed.data, 'nextStep');
    expect(nextStep).toContain('get_availability');
    expect(nextStep).toContain('create_booking');
    expect(nextStep).toContain('new idempotencyKey');

    expect(await offered()).toBe(true);

    const again = await pair.call('create_booking', booking('expiry-create-2'));
    expect(again.isError).toBe(false);
    expect(again.data['status']).toBe('held');
    expect(stringField(again.data, 'holdId')).not.toBe(holdId);
  });
});
