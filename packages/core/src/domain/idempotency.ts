// Idempotency handling (Req 7.11, 7.12, 9.7, 11.11, 12.11, 14.2-14.8, 14.11, 14.12).
// Wraps a mutation so a repeated Idempotency_Key replays the stored result instead of re-executing.
import { createHash } from 'node:crypto';
import { type BookingError, type Result, err } from '../errors.js';
import type { ClockPort } from '../ports/clock.js';
import type { StoragePort } from '../ports/storage.js';
import type { IdempotencyKey, IdempotencyRecord } from '../types.js';

/** Field names that carry plaintext secrets and must never be stored (Req 14.12). */
export const SECRET_FIELD_NAMES: readonly string[] = [
  'confirmationCode',
  'managementToken',
  'ownerCredential',
];

const MANAGEMENT_TOKEN_FIELD = 'managementToken';

export interface IdempotentOutcome<T> {
  /** Fresh result, or the stored result (without secrets) on replay. */
  readonly result: Result<T>;
  /** True when the result came from a stored record rather than this call's execution. */
  readonly replayed: boolean;
  /**
   * True when a Management_Token was issued by the first execution. On a replay
   * the token itself is absent and this flag tells the caller it was already issued (Req 14.11).
   */
  readonly managementTokenAlreadyIssued: boolean;
}

export interface IdempotentCall<T> {
  readonly storage: StoragePort;
  readonly clock: ClockPort;
  readonly key: IdempotencyKey;
  /** Normalized request payload; its digest detects key reuse with different input. */
  readonly payload: unknown;
  /** The mutation. Business errors are returned as `err(...)` and stored as the key's result. */
  readonly execute: () => Promise<Result<T>>;
}

/** Deterministic JSON: object keys sorted, `undefined` members dropped. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) sorted[k] = (v as Record<string, unknown>)[k];
      return sorted;
    }
    return v;
  });
}

/** SHA-256 hex digest of the canonical form of the payload. */
export function payloadDigest(payload: unknown): string {
  return createHash('sha256')
    .update('bookbone:idem:v1\0')
    .update(canonicalJson(payload) ?? 'null', 'utf8')
    .digest('hex');
}

/** Deep copy with every secret field removed. */
export function stripSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => stripSecrets(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (!SECRET_FIELD_NAMES.includes(k)) out[k] = stripSecrets(v);
    }
    return out as T;
  }
  return value;
}

/** True when the value carries a non-empty Management_Token anywhere in its structure. */
function containsManagementToken(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsManagementToken);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(
      ([k, v]) =>
        (k === MANAGEMENT_TOKEN_FIELD && typeof v === 'string' && v.length > 0) ||
        containsManagementToken(v),
    );
  }
  return false;
}

// Operations running in this process, per storage. Guarantees one execution for
// concurrent same-key calls; `putIdempotencyRecordIfAbsent` arbitrates across processes.
const inFlight = new WeakMap<StoragePort, Map<string, Promise<IdempotentOutcome<unknown>>>>();

function conflict(): IdempotentOutcome<never> {
  return {
    result: err<BookingError>({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
      message: 'The Idempotency_Key was already used with a different payload.',
    }),
    replayed: false,
    managementTokenAlreadyIssued: false,
  };
}

function replay<T>(record: IdempotencyRecord): IdempotentOutcome<T> {
  return {
    result: record.result as Result<T>,
    replayed: true,
    managementTokenAlreadyIssued: record.tokenAlreadyIssued,
  };
}

/**
 * Executes `call.execute` at most once per Idempotency_Key (until retention elapses).
 * - unseen key: execute, store the stripped result, return the full result (with the token);
 * - same key, same payload: return the stored result without re-executing and without a token;
 * - same key, different payload: IDEMPOTENCY_KEY_CONFLICT, stored record untouched.
 * Business errors are stored like successes. Thrown exceptions are not stored.
 */
export async function runIdempotent<T>(call: IdempotentCall<T>): Promise<IdempotentOutcome<T>> {
  const digest = payloadDigest(call.payload);

  let pending = inFlight.get(call.storage);
  if (pending === undefined) {
    pending = new Map();
    inFlight.set(call.storage, pending);
  }
  const running = pending.get(call.key);
  if (running !== undefined) {
    // Concurrent call with the same key: wait for the first, then resolve against its record.
    await running.catch(() => undefined);
    return resolveExisting<T>(call, digest);
  }

  const promise = executeFresh(call, digest);
  pending.set(call.key, promise);
  try {
    return (await promise) as IdempotentOutcome<T>;
  } finally {
    pending.delete(call.key);
  }
}

async function resolveExisting<T>(
  call: IdempotentCall<T>,
  digest: string,
): Promise<IdempotentOutcome<T>> {
  const existing = await call.storage.getIdempotencyRecord(call.key);
  if (existing === undefined) return executeFresh(call, digest); // expired or first run threw
  return existing.payloadDigest === digest ? replay<T>(existing) : conflict();
}

async function executeFresh<T>(
  call: IdempotentCall<T>,
  digest: string,
): Promise<IdempotentOutcome<T>> {
  const existing = await call.storage.getIdempotencyRecord(call.key);
  if (existing !== undefined) {
    return existing.payloadDigest === digest ? replay<T>(existing) : conflict();
  }

  const result = await call.execute();
  const issuedToken = result.ok && containsManagementToken(result.value);
  const record: IdempotencyRecord = {
    key: call.key,
    payloadDigest: digest,
    result: stripSecrets(result),
    tokenAlreadyIssued: issuedToken,
    storedAt: await call.clock.now(),
  };

  const stored = await call.storage.putIdempotencyRecordIfAbsent(record);
  if (canonicalJson(stored) === canonicalJson(record)) {
    // We own the record: the issuing execution is the only one that sees the token.
    return { result, replayed: false, managementTokenAlreadyIssued: issuedToken };
  }
  // Another process stored first; its record wins.
  return stored.payloadDigest === digest ? replay<T>(stored) : conflict();
}
