import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TOOL_REGISTRY, type ToolDefinition } from './tool-registry.js';

// Minimal valid input for each of the ten tools, built by hand.
const idArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/);
const keyArb = fc.stringMatching(/^[A-Za-z0-9-]{1,40}$/);
const secretArb = fc.stringMatching(/^[A-Za-z0-9]{1,40}$/);
const dateArb = fc
  .tuple(
    fc.integer({ min: 2026, max: 2030 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
  )
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
const startArb = dateArb.chain((d) =>
  fc
    .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
    .map(([h, m]) => `${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`),
);
const customerArb = fc.record({
  name: fc.stringMatching(/^[A-Za-z]{1,30}$/),
  email: fc.stringMatching(/^[a-z]{1,10}@[a-z]{1,10}\.com$/),
});
const bookingArb = fc.record({
  serviceSequence: fc.array(idArb, { minLength: 1, maxLength: 1 }),
  start: startArb,
  staffAssignments: fc.array(idArb, { minLength: 1, maxLength: 1 }),
  customer: customerArb,
  idempotencyKey: keyArb,
});

const validInputArb: Readonly<Record<string, fc.Arbitrary<Record<string, unknown>>>> = {
  list_services: fc.constant({}),
  get_availability: fc.record({
    serviceSequence: fc.array(idArb, { minLength: 1, maxLength: 3 }),
    startDate: dateArb,
    endDate: dateArb,
  }),
  create_booking: bookingArb,
  confirm_booking: fc.record({
    holdId: idArb,
    confirmationCode: secretArb,
    idempotencyKey: keyArb,
  }),
  cancel_booking: fc.record({ id: idArb, managementToken: secretArb, idempotencyKey: keyArb }),
  reschedule_booking: fc.record({
    bookingId: idArb,
    newStart: startArb,
    managementToken: secretArb,
    idempotencyKey: keyArb,
  }),
  book_as_owner: bookingArb.chain((b) => secretArb.map((ownerKey) => ({ ...b, ownerKey }))),
  confirm_hold_as_owner: fc.record({ holdId: idArb, ownerKey: secretArb, idempotencyKey: keyArb }),
  cancel_as_owner: fc.record({ id: idArb, ownerKey: secretArb, idempotencyKey: keyArb }),
  reschedule_as_owner: fc.record({
    bookingId: idArb,
    newStart: startArb,
    ownerKey: secretArb,
    idempotencyKey: keyArb,
  }),
};

function schemaProperties(tool: ToolDefinition): string[] {
  const props = tool.inputSchema['properties'];
  return typeof props === 'object' && props !== null ? Object.keys(props) : [];
}

describe('Feature: mcp-server, Property 2: Strict schemas reject unknown fields', () => {
  it('covers every tool in the registry', () => {
    expect(Object.keys(validInputArb).sort()).toEqual(TOOL_REGISTRY.map((t) => t.name).sort());
  });

  for (const tool of TOOL_REGISTRY) {
    it(`**Validates: Requirements 2.4, 1.3** ${tool.name} rejects one extra field with UNKNOWN_FIELD`, () => {
      const known = new Set(schemaProperties(tool));
      const arb = validInputArb[tool.name];
      if (arb === undefined) throw new Error(`no generator for ${tool.name}`);
      fc.assert(
        fc.property(
          arb,
          fc.string({ maxLength: 20 }).filter((s) => !known.has(s)),
          fc.anything(),
          (valid, extraName, extraValue) => {
            // The generated input is valid before the extra field is added.
            expect(tool.validate(valid).ok).toBe(true);
            // defineProperty creates an own key even for names such as "__proto__".
            const input: Record<string, unknown> = { ...valid };
            Object.defineProperty(input, extraName, {
              value: extraValue,
              enumerable: true,
              writable: true,
              configurable: true,
            });
            const result = tool.validate(input);
            expect(result.ok).toBe(false);
            expect(result.invalidFields).toContainEqual({
              field: extraName,
              reason: 'UNKNOWN_FIELD',
            });
          },
        ),
        { numRuns: 100 },
      );
    });
  }
});
