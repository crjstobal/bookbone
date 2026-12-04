// Concurrency through the MCP surface: two agents book the same slot at the same moment.
// Validates: Requirements 4.5, 11.5
import { afterEach, describe, expect, it } from 'vitest';
import { createTestPair, getSlots, TEST_CUSTOMER } from './helpers.js';
import type { TestPair } from './helpers.js';

describe('concurrent create_booking', () => {
  let pair: TestPair | undefined;

  afterEach(async () => {
    await pair?.close();
    pair = undefined;
  });

  it('holds the slot once and answers the other call with SLOT_UNAVAILABLE and alternatives', async () => {
    pair = await createTestPair();
    const service = { id: 'mens-cut' };

    const slots = await getSlots(pair, {
      serviceSequence: [service.id],
      startDate: '2026-12-09',
      endDate: '2026-12-09',
    });
    const slot = slots[0];
    if (slot === undefined) throw new Error('test setup: no slot available');

    const booking = (key: string, email: string): Record<string, unknown> => ({
      serviceSequence: [service.id],
      start: slot.start,
      staffAssignments: [...slot.staffAssignments],
      customer: { ...TEST_CUSTOMER, email },
      idempotencyKey: key,
    });

    const [a, b] = await Promise.all([
      pair.call('create_booking', booking('concurrent-key-aaaaaaaa', 'a@example.com')),
      pair.call('create_booking', booking('concurrent-key-bbbbbbbb', 'b@example.com')),
    ]);

    const results = [a, b];
    const held = results.filter((r) => !r.isError);
    const failed = results.filter((r) => r.isError);
    expect(held).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(held[0]?.data['status']).toBe('held');

    const error = failed[0]?.data ?? {};
    expect(error['code']).toBe('SLOT_UNAVAILABLE');
    const alternatives = error['alternatives'];
    expect(Array.isArray(alternatives)).toBe(true);
    expect((alternatives as unknown[]).length).toBeGreaterThan(0);
    expect((alternatives as unknown[]).length).toBeLessThanOrEqual(5);
  });
});
