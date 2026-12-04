// A business whose catalog has no prices (the restaurant example) must list and book normally.
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REPO_ROOT,
  TEST_CUSTOMER,
  createTestPair,
  getSlots,
  latestConfirmationCode,
  stringField,
} from './helpers.js';
import type { TestPair } from './helpers.js';

const CONFIG = resolve(REPO_ROOT, 'examples/restaurant/src/bookbone.config.ts');
const SEED = resolve(REPO_ROOT, 'examples/restaurant/src/seed.ts');

describe('services without a price (restaurant example)', () => {
  let pair: TestPair | undefined;
  afterEach(async () => {
    await pair?.close();
    pair = undefined;
  });

  it('lists services with no displayPrice and books a party of 4', async () => {
    const p = await createTestPair({ configPath: CONFIG, seedPath: SEED });
    pair = p;
    const listed = await p.call('list_services', {});
    expect(listed.isError).toBe(false);
    expect(listed.serialized).not.toMatch(/displayPrice|undefined|NaN|null/);
    const services = listed.data['services'] as Record<string, unknown>[];
    const party4 = services.find((s) => s['id'] === 'party-of-4');
    expect(party4?.['displayName']).toBe('Table for 4');
    expect(party4).not.toHaveProperty('displayPrice');

    const slots = await getSlots(p, {
      serviceSequence: ['party-of-4'],
      startDate: '2026-12-09',
      endDate: '2026-12-09',
    });
    const slot = slots[0];
    if (slot === undefined) throw new Error('expected a free slot');
    const held = await p.call('create_booking', {
      serviceSequence: ['party-of-4'],
      start: slot.start,
      staffAssignments: slot.staffAssignments,
      customer: TEST_CUSTOMER,
      idempotencyKey: 'no-price-hold-1',
    });
    expect(held.isError).toBe(false);
    const confirmed = await p.call('confirm_booking', {
      holdId: stringField(held.data, 'holdId'),
      confirmationCode: latestConfirmationCode(p.captured),
      idempotencyKey: 'no-price-confirm-1',
    });
    expect(confirmed.isError).toBe(false);
    expect(confirmed.data['status']).toBe('confirmed');
  });
});
