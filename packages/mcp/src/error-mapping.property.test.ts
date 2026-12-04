import type { BookingError, BookingErrorCode } from '@bookbone/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mapEngineError } from './error-mapping.js';

const CODES = [
  'SLOT_UNAVAILABLE',
  'HOLD_EXPIRED',
  'INSUFFICIENT_LEAD_TIME',
  'IDEMPOTENCY_KEY_CONFLICT',
  'ATTEMPT_LIMIT_REACHED',
  'DEADLINE_PASSED',
  'UNAUTHORIZED',
  'VALIDATION_ERROR',
  'LOCAL_TIME_NONEXISTENT',
  'LOCAL_TIME_AMBIGUOUS',
] as const satisfies readonly BookingErrorCode[];

const jsonDetails = fc.dictionary(fc.string(), fc.jsonValue());

/** Details shaped the way a real engine error of that code carries them. */
function detailsFor(code: BookingErrorCode): fc.Arbitrary<Record<string, unknown>> {
  switch (code) {
    case 'LOCAL_TIME_AMBIGUOUS':
      return fc.record({ offsets: fc.tuple(fc.string(), fc.string()) });
    case 'INSUFFICIENT_LEAD_TIME':
      return fc.record({ earliestStart: fc.string() });
    case 'DEADLINE_PASSED':
      return fc.record({ limit: fc.string() });
    default:
      return jsonDetails;
  }
}

const engineErrorArb: fc.Arbitrary<BookingError> = fc
  .constantFrom(...CODES)
  .chain((code) =>
    fc.record({ code: fc.constant(code), message: fc.string(), details: detailsFor(code) }),
  );

describe('Feature: mcp-server, Property 3: The error mapping is total and label-stable over the engine error codes', () => {
  it('covers every BookingErrorCode (ten codes)', () => {
    expect(new Set(CODES).size).toBe(10);
  });

  // **Validates: Requirements 8.1, 8.3, 8.4, 8.5, 8.6, 8.8, 8.9, 8.10**
  it('never throws, keeps the code unchanged and returns a non-empty nextStep', () => {
    fc.assert(
      fc.property(engineErrorArb, (error) => {
        const mapped = mapEngineError(error);
        expect(mapped.code).toBe(error.code);
        expect(typeof mapped.nextStep).toBe('string');
        expect(mapped.nextStep.trim().length).toBeGreaterThan(0);
      }),
      { numRuns: 200 },
    );
  });

  it('also holds when details is absent', () => {
    fc.assert(
      fc.property(fc.constantFrom(...CODES), fc.string(), (code, message) => {
        const mapped = mapEngineError({ code, message });
        expect(mapped.code).toBe(code);
        expect(mapped.nextStep.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });
});
