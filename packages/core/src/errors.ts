export type BookingErrorCode =
  | 'SLOT_UNAVAILABLE'
  | 'HOLD_EXPIRED'
  | 'INSUFFICIENT_LEAD_TIME'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'ATTEMPT_LIMIT_REACHED'
  | 'DEADLINE_PASSED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR'
  | 'LOCAL_TIME_NONEXISTENT'
  | 'LOCAL_TIME_AMBIGUOUS';

export interface BookingError {
  /** Stable machine-readable code (Requirement 19.6). */
  readonly code: BookingErrorCode;
  /** Human-readable message; may change between versions. */
  readonly message: string;
  /** Extra context, e.g. field name, received value, offsets. */
  readonly details?: Readonly<Record<string, unknown>>;
}

export type Result<T, E = BookingError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
