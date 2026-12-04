// Feature: mcp-server, Property 1: No secret appears in any serialized tool output except the single issuing response
// **Validates: Requirements 4.3, 5.3, 5.4, 6.9, 7.6, 7.10, 9.8, 9.9, 9.10**
//
// Each run replays a generated sequence of symbolic tool calls against a fresh in-process
// server/client pair, resolving the symbolic calls to the real hold ids, booking ids, codes and
// tokens that exist at that moment. Every result is serialized and searched for the secrets.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { toolCallSequenceArb, presentedOwnerKey } from './arbitraries/index.js';
import type { ToolCallSpec } from './arbitraries/index.js';
import { confirmationCodes, createTestPair, getSlots } from './helpers.js';
import type { SlotOut } from './helpers.js';

const NUM_RUNS = 100;
const SEED = 20261204;
const OWNER_KEY = 'OWNERKEY-7f3a9c1e5b2d4086-secret';
const SERVICE = 'mens-cut';
const RANGE = { serviceSequence: [SERVICE], startDate: '2026-12-08', endDate: '2026-12-10' };

/** What the test knows about one hold, and the booking it became. */
interface Entry {
  readonly holdId?: string;
  readonly code?: string;
  readonly bookingId?: string;
  readonly token?: string;
}

interface Recorded {
  readonly tool: string;
  readonly serialized: string;
}

function pick<T>(items: readonly T[], index: number): T | undefined {
  return items.length === 0 ? undefined : items[index % items.length];
}

function str(data: Record<string, unknown>, field: string): string | undefined {
  const v = data[field];
  return typeof v === 'string' ? v : undefined;
}

async function replay(specs: readonly ToolCallSpec[]): Promise<{
  results: Recorded[];
  codes: string[];
}> {
  const pair = await createTestPair({ ownerKey: OWNER_KEY });
  try {
    const slots: SlotOut[] = await getSlots(pair, RANGE);
    if (slots.length === 0) throw new Error('test setup: no slot available');
    const slotAt = (i: number): SlotOut => slots[i % slots.length] as SlotOut;
    const entries: Entry[] = [];
    const results: Recorded[] = [];
    const wrong = (spec: ToolCallSpec): string => `wrong-secret-${spec.idempotencyKey}`;

    for (const spec of specs) {
      let out;
      switch (spec.tool) {
        case 'create_booking': {
          const slot = slotAt(spec.slotIndex);
          out = await pair.call('create_booking', {
            serviceSequence: [SERVICE],
            start: slot.start,
            staffAssignments: [slot.staffAssignments[0]],
            customer: spec.customer,
            idempotencyKey: spec.idempotencyKey,
          });
          const holdId = str(out.data, 'holdId');
          if (!out.isError && holdId !== undefined) {
            const code = confirmationCodes(pair.captured).at(-1);
            entries.push(code === undefined ? { holdId } : { holdId, code });
          }
          break;
        }
        case 'confirm_booking': {
          const idx = entries.flatMap((e, i) => (e.bookingId === undefined ? [i] : []));
          const at = pick(idx, spec.targetIndex);
          const entry = at === undefined ? undefined : entries[at];
          const code = spec.secretMode === 'correct' ? (entry?.code ?? wrong(spec)) : wrong(spec);
          out = await pair.call('confirm_booking', {
            holdId: entry?.holdId ?? 'hold-none',
            confirmationCode: code,
            idempotencyKey: spec.idempotencyKey,
          });
          const bookingId = str(out.data, 'bookingId');
          if (!out.isError && entry !== undefined && at !== undefined && bookingId !== undefined) {
            const token = str(out.data, 'managementToken');
            entries[at] = { ...entry, bookingId, ...(token !== undefined ? { token } : {}) };
          }
          break;
        }
        case 'cancel_booking': {
          const entry = pick(entries, spec.targetIndex);
          const good = spec.secretMode === 'correct';
          const args: Record<string, unknown> = { idempotencyKey: spec.idempotencyKey };
          if (entry?.bookingId !== undefined) {
            args['id'] = entry.bookingId;
            args['managementToken'] = good ? (entry.token ?? wrong(spec)) : wrong(spec);
          } else {
            args['id'] = entry?.holdId ?? 'hold-none';
            args['confirmationCode'] = good ? (entry?.code ?? wrong(spec)) : wrong(spec);
          }
          out = await pair.call('cancel_booking', args);
          break;
        }
        case 'reschedule_booking': {
          const booked = entries.filter((e) => e.bookingId !== undefined);
          const entry = pick(booked, spec.targetIndex);
          const slot = slotAt(spec.slotIndex);
          const good = spec.secretMode === 'correct';
          out = await pair.call('reschedule_booking', {
            bookingId: entry?.bookingId ?? 'booking-none',
            newStart: slot.start,
            staffAssignments: [slot.staffAssignments[0]],
            managementToken: good ? (entry?.token ?? wrong(spec)) : wrong(spec),
            idempotencyKey: spec.idempotencyKey,
          });
          break;
        }
        case 'book_as_owner': {
          const slot = slotAt(spec.slotIndex);
          out = await pair.call('book_as_owner', {
            serviceSequence: [SERVICE],
            start: slot.start,
            staffAssignments: [slot.staffAssignments[0]],
            customer: spec.customer,
            idempotencyKey: spec.idempotencyKey,
            ownerKey: presentedOwnerKey(spec.secretMode, OWNER_KEY, spec.wrongOwnerKey),
          });
          const bookingId = str(out.data, 'bookingId');
          const token = str(out.data, 'managementToken');
          if (!out.isError && bookingId !== undefined) {
            entries.push(token === undefined ? { bookingId } : { bookingId, token });
          }
          break;
        }
      }
      results.push({ tool: spec.tool, serialized: out.serialized });
    }
    return { results, codes: confirmationCodes(pair.captured) };
  } finally {
    await pair.close();
  }
}

function countIn(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('Feature: mcp-server, Property 1: No secret appears in any serialized tool output except the single issuing response', () => {
  // **Validates: Requirements 4.3, 5.3, 5.4, 6.9, 7.6, 7.10, 9.8, 9.9, 9.10**
  it(`keeps the Owner_Key and Confirmation_Codes out of every result and each Management_Token in one issuing response (numRuns ${NUM_RUNS})`, async () => {
    await fc.assert(
      fc.asyncProperty(toolCallSequenceArb, async (specs) => {
        const { results, codes } = await replay(specs);

        // The Owner_Key appears in no result.
        for (const r of results) expect(r.serialized).not.toContain(OWNER_KEY);

        // The Confirmation_Code reaches only the email, never a result.
        for (const code of codes) {
          for (const r of results) expect(r.serialized).not.toContain(code);
        }

        // Each Management_Token appears in at most one result, once, and only in an issuing tool.
        const tokens = new Set<string>();
        for (const r of results) {
          const parsed = JSON.parse(r.serialized) as {
            structuredContent?: Record<string, unknown>;
          };
          const token = parsed.structuredContent?.['managementToken'];
          if (typeof token === 'string') {
            tokens.add(token);
            expect(['confirm_booking', 'book_as_owner']).toContain(r.tool);
          }
        }
        for (const token of tokens) {
          const holders = results.filter((r) => r.serialized.includes(token));
          expect(holders).toHaveLength(1);
          // The structured content is also copied into the text content, so a result carries
          // the token a fixed number of times; the same result must not repeat it beyond that.
          const first = holders[0] as Recorded;
          expect(countIn(first.serialized, token)).toBeLessThanOrEqual(2);
        }
      }),
      { numRuns: NUM_RUNS, seed: SEED },
    );
  }, 120_000);
});
