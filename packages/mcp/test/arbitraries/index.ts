// Shared fast-check generators for the cross-module tests of @bookbone/mcp.
import fc from 'fast-check';

/** An idempotency key: 1 to 64 URL-safe characters (the tool limit is 128). */
export const idempotencyKeyArb: fc.Arbitrary<string> = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/);

/** Customer data that passes validation. Addresses use a reserved example domain. */
export const customerArb: fc.Arbitrary<{ name: string; email: string }> = fc.record({
  name: fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,29}$/),
  email: fc.stringMatching(/^[a-z][a-z0-9]{0,15}$/).map((local) => `${local}@example.com`),
});

/** Whether a generated call presents the right or a wrong secret. */
export type SecretMode = 'correct' | 'wrong';
export const secretModeArb: fc.Arbitrary<SecretMode> = fc.constantFrom('correct', 'wrong');

/** A wrong Owner_Key that never equals the real one (the real key in tests has no leading '!'). */
export const wrongOwnerKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[A-Za-z0-9]{1,24}$/)
  .map((s) => `!${s}`);

/**
 * Picks the Owner_Key a call presents: the real key, or a wrong one. Use together with
 * `secretModeArb`; the test resolves it against the key it configured.
 */
export function presentedOwnerKey(mode: SecretMode, realKey: string, wrongKey: string): string {
  return mode === 'correct' ? realKey : wrongKey;
}

/**
 * A symbolic tool call. It carries no real identifiers, because holds, bookings, codes and tokens
 * only exist at run time. The test resolves it against the state of its own in-process pair:
 * `slotIndex` picks an availability slot (modulo the slot count), `targetIndex` picks an earlier
 * hold or booking (modulo how many exist), and `secretMode` says whether to present the real
 * code, token or Owner_Key, or a wrong one.
 */
export type ToolCallSpec =
  | {
      readonly tool: 'create_booking';
      readonly idempotencyKey: string;
      readonly slotIndex: number;
      readonly customer: { name: string; email: string };
    }
  | {
      readonly tool: 'confirm_booking';
      readonly idempotencyKey: string;
      readonly targetIndex: number;
      readonly secretMode: SecretMode;
    }
  | {
      readonly tool: 'cancel_booking';
      readonly idempotencyKey: string;
      readonly targetIndex: number;
      readonly secretMode: SecretMode;
    }
  | {
      readonly tool: 'reschedule_booking';
      readonly idempotencyKey: string;
      readonly targetIndex: number;
      readonly slotIndex: number;
      readonly secretMode: SecretMode;
    }
  | {
      readonly tool: 'book_as_owner';
      readonly idempotencyKey: string;
      readonly slotIndex: number;
      readonly customer: { name: string; email: string };
      readonly secretMode: SecretMode;
      readonly wrongOwnerKey: string;
    };

const indexArb = fc.nat({ max: 1000 });

/** One symbolic tool call, drawn from the five tools of Property 1. */
export const toolCallSpecArb: fc.Arbitrary<ToolCallSpec> = fc.oneof(
  fc.record({
    tool: fc.constant('create_booking' as const),
    idempotencyKey: idempotencyKeyArb,
    slotIndex: indexArb,
    customer: customerArb,
  }),
  fc.record({
    tool: fc.constant('confirm_booking' as const),
    idempotencyKey: idempotencyKeyArb,
    targetIndex: indexArb,
    secretMode: secretModeArb,
  }),
  fc.record({
    tool: fc.constant('cancel_booking' as const),
    idempotencyKey: idempotencyKeyArb,
    targetIndex: indexArb,
    secretMode: secretModeArb,
  }),
  fc.record({
    tool: fc.constant('reschedule_booking' as const),
    idempotencyKey: idempotencyKeyArb,
    targetIndex: indexArb,
    slotIndex: indexArb,
    secretMode: secretModeArb,
  }),
  fc.record({
    tool: fc.constant('book_as_owner' as const),
    idempotencyKey: idempotencyKeyArb,
    slotIndex: indexArb,
    customer: customerArb,
    secretMode: secretModeArb,
    wrongOwnerKey: wrongOwnerKeyArb,
  }),
);

/** A sequence of 1 to 12 symbolic tool calls. */
export const toolCallSequenceArb: fc.Arbitrary<ToolCallSpec[]> = fc.array(toolCallSpecArb, {
  minLength: 1,
  maxLength: 12,
});
