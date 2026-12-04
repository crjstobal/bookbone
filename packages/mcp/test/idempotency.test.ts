// Cross-module test: idempotency keys through the in-process MCP server.
// Validates: Requirements 2.6, 2.8, 2.9, 2.12, 11.6
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_CUSTOMER, createTestPair, getSlots, stringField } from './helpers.js';
import type { SlotOut, TestPair } from './helpers.js';

const SERVICE = 'mens-cut';
const RANGE = { serviceSequence: [SERVICE], startDate: '2026-12-08', endDate: '2026-12-10' };

describe('idempotency through the MCP server', () => {
  let pair: TestPair;
  let slot: SlotOut;

  function bookingArgs(key: string | undefined, overrides: Record<string, unknown> = {}) {
    const args: Record<string, unknown> = {
      serviceSequence: [SERVICE],
      start: slot.start,
      staffAssignments: [slot.staffAssignments[0]],
      customer: { ...TEST_CUSTOMER },
      ...overrides,
    };
    if (key !== undefined) args['idempotencyKey'] = key;
    return args;
  }

  beforeEach(async () => {
    pair = await createTestPair();
    const slots = await getSlots(pair, RANGE);
    const first = slots[0];
    if (first === undefined) throw new Error('test setup: no slot available');
    slot = first;
  });

  afterEach(async () => {
    await pair.close();
  });

  it('returns the same result for a repeat with the same key and payload, with one Hold', async () => {
    const first = await pair.call('create_booking', bookingArgs('key-repeat-1'));
    const second = await pair.call('create_booking', bookingArgs('key-repeat-1'));

    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    expect(second.data).toEqual(first.data);
    expect(first.data['status']).toBe('held');

    // A single Hold occupies the slot: another key cannot take it.
    const other = await pair.call('create_booking', bookingArgs('key-repeat-2'));
    expect(other.isError).toBe(true);
    expect(other.data['code']).toBe('SLOT_UNAVAILABLE');

    // The repeat did not create a second Hold: the slot is gone exactly once.
    const after = await getSlots(pair, RANGE);
    expect(
      after.filter(
        (s) => s.start === slot.start && s.staffAssignments[0] === slot.staffAssignments[0],
      ),
    ).toHaveLength(0);
    expect(stringField(first.data, 'holdId')).toBe(stringField(second.data, 'holdId'));
  });

  it('returns IDEMPOTENCY_KEY_CONFLICT for the same key with a different payload', async () => {
    const first = await pair.call('create_booking', bookingArgs('key-conflict'));
    expect(first.isError).toBe(false);

    const second = await pair.call(
      'create_booking',
      bookingArgs('key-conflict', {
        customer: { name: 'Someone Else', email: 'else@example.com' },
      }),
    );
    expect(second.isError).toBe(true);
    expect(second.data['code']).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('rejects a mutating call with no idempotencyKey as INVALID_INPUT and generates none', async () => {
    const missing = await pair.call('create_booking', bookingArgs(undefined));
    expect(missing.isError).toBe(true);
    expect(missing.data['code']).toBe('INVALID_INPUT');

    // The server did not make up a key: the slot is still free and bookable.
    const slots = await getSlots(pair, RANGE);
    expect(slots.some((s) => s.start === slot.start)).toBe(true);
    const ok = await pair.call('create_booking', bookingArgs('key-after-missing'));
    expect(ok.isError).toBe(false);
  });
});
