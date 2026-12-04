import { describe, expect, it } from 'vitest';
import type { BookingError, BookingErrorCode } from '@bookbone/core';
import { internalError, invalidInputError, mapEngineError } from './error-mapping.js';

function engineError(code: BookingErrorCode, details?: BookingError['details']): BookingError {
  return {
    code,
    message: `engine says ${code}`,
    ...(details === undefined ? {} : { details }),
  } as BookingError;
}

const ALL_CODES: readonly BookingErrorCode[] = [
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
];

describe('mapEngineError', () => {
  it.each(ALL_CODES)('%s keeps code and message and has a non-empty nextStep', (code) => {
    const mapped = mapEngineError(engineError(code));
    expect(mapped.code).toBe(code);
    expect(mapped.message).toBe(`engine says ${code}`);
    expect(mapped.nextStep.length).toBeGreaterThan(0);
  });

  it('SLOT_UNAVAILABLE tells the Agent to offer alternatives or check availability', () => {
    const { nextStep } = mapEngineError(engineError('SLOT_UNAVAILABLE'));
    expect(nextStep).toContain('alternatives');
    expect(nextStep).toContain('get_availability');
  });

  it('HOLD_EXPIRED tells the Agent to call get_availability and create_booking again', () => {
    const { nextStep } = mapEngineError(engineError('HOLD_EXPIRED'));
    expect(nextStep).toContain('get_availability');
    expect(nextStep).toContain('create_booking');
  });

  it('INSUFFICIENT_LEAD_TIME keeps earliestStart in details', () => {
    const mapped = mapEngineError(
      engineError('INSUFFICIENT_LEAD_TIME', { earliestStart: '2030-01-01T10:00:00Z', extra: 1 }),
    );
    expect(mapped.details).toEqual({ earliestStart: '2030-01-01T10:00:00Z' });
    expect(mapped.nextStep).toContain('earliest start');
  });

  it('IDEMPOTENCY_KEY_CONFLICT tells the Agent to use a new key', () => {
    const { nextStep } = mapEngineError(engineError('IDEMPOTENCY_KEY_CONFLICT'));
    expect(nextStep).toContain('new idempotencyKey');
  });

  it('ATTEMPT_LIMIT_REACHED tells the Agent to stop and start a new booking', () => {
    const { nextStep } = mapEngineError(engineError('ATTEMPT_LIMIT_REACHED'));
    expect(nextStep).toContain('Stop retrying');
    expect(nextStep).toContain('new booking');
  });

  it('DEADLINE_PASSED keeps the UTC limit and tells the Customer to contact the business', () => {
    const mapped = mapEngineError(
      engineError('DEADLINE_PASSED', { limit: '2030-01-01T10:00:00Z', other: 'x' }),
    );
    expect(mapped.details).toEqual({ limit: '2030-01-01T10:00:00Z' });
    expect(mapped.nextStep).toContain('contact the business');
  });

  it('UNAUTHORIZED asks to re-read the code and reveals nothing beyond the code', () => {
    const mapped = mapEngineError(
      engineError('UNAUTHORIZED', {
        storedCode: 'ABC123',
        confirmationCode: 'ABC123',
        attempts: 2,
        remainingAttempts: 1,
      }),
    );
    expect(mapped.nextStep).toContain('re-read the code');
    expect(mapped.details).toBeUndefined();
    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain('ABC123');
    expect(serialized).not.toMatch(/attempt(s)?"|remaining/i);
  });

  it('LOCAL_TIME_AMBIGUOUS copies offsets verbatim and asks which offset applies', () => {
    const offsets = ['+02:00', '+01:00'];
    const mapped = mapEngineError(engineError('LOCAL_TIME_AMBIGUOUS', { offsets }));
    expect(mapped.details).toEqual({ offsets });
    expect(mapped.nextStep).toContain('which offset');
    expect(mapped.nextStep).toContain('details.offsets');
  });

  it('LOCAL_TIME_NONEXISTENT explains the clock change and asks for another time', () => {
    const { nextStep } = mapEngineError(engineError('LOCAL_TIME_NONEXISTENT'));
    expect(nextStep).toContain('clocks change');
    expect(nextStep).toContain('another time');
  });

  it('VALIDATION_ERROR copies details but removes secret-looking fields', () => {
    const mapped = mapEngineError(
      engineError('VALIDATION_ERROR', { field: 'confirmationCode', value: 'SECRET1', note: 'bad' }),
    );
    expect(JSON.stringify(mapped)).not.toContain('SECRET1');
    expect(mapped.details).toEqual({ field: 'confirmationCode', note: 'bad' });
  });
});

describe('invalidInputError', () => {
  it('names each invalid field with INVALID_INPUT', () => {
    const mapped = invalidInputError([
      { field: 'serviceId', reason: 'required' },
      { field: 'start', reason: 'not ISO 8601' },
    ]);
    expect(mapped.code).toBe('INVALID_INPUT');
    expect(mapped.message).toContain('serviceId');
    expect(mapped.message).toContain('start');
    expect(mapped.details).toEqual({
      invalidFields: [
        { field: 'serviceId', reason: 'required' },
        { field: 'start', reason: 'not ISO 8601' },
      ],
    });
    expect(mapped.nextStep.length).toBeGreaterThan(0);
  });

  it('caps the listed fields at 50', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ field: `f${i}`, reason: 'bad' }));
    const mapped = invalidInputError(many);
    expect((mapped.details?.['invalidFields'] as unknown[]).length).toBe(50);
  });
});

describe('internalError', () => {
  it('has a fixed message with no stack-like text', () => {
    const mapped = internalError();
    expect(mapped.code).toBe('INTERNAL_ERROR');
    expect(mapped.nextStep.length).toBeGreaterThan(0);
    expect(mapped.details).toBeUndefined();
    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toMatch(/\bat\s+\S+\s*\(|node_modules|\/Users\/|\.ts:\d+|Error:/);
    expect(internalError()).toEqual(mapped);
  });
});
