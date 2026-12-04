// Strict_Validation primitives shared by every Tool_Definition.
// SDK-independent: no MCP SDK and no @bookbone/core import. The shape mirrors the `Collector`
// of packages/core/src/domain/validation.ts so both validators read the same way.

/** Maximum number of invalid fields reported to the Agent. */
export const MAX_INVALID_FIELDS = 50;
export const IDEMPOTENCY_KEY_MIN = 1;
export const IDEMPOTENCY_KEY_MAX = 128;

const TIME_MAX = 64;
// ISO 8601 date-time. The offset is optional so a local time can reach the engine, which
// resolves it in the business time zone and reports ambiguity itself.
const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?$/;

export type RawRecord = Record<string, unknown>;

export interface InvalidField {
  readonly field: string;
  readonly reason: string;
}

/** Structurally identical to `StrictValidationResult<T>` of the Tool_Registry. */
export interface ValidationOutcome<T> {
  readonly ok: boolean;
  readonly value?: T;
  /** Present when `ok` is false: at most 50 entries. */
  readonly invalidFields?: readonly InvalidField[];
}

export function isRecord(v: unknown): v is RawRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Collects invalid fields in discovery order. The first reason for a field wins. */
export class FieldCollector {
  readonly reasons = new Map<string, string>();

  fail(field: string, reason: string): void {
    if (!this.reasons.has(field)) this.reasons.set(field, reason);
  }

  unknownField(field: string): void {
    this.fail(field, 'UNKNOWN_FIELD');
  }

  get failed(): boolean {
    return this.reasons.size > 0;
  }

  /** Up to MAX_INVALID_FIELDS entries. */
  toInvalidFields(): InvalidField[] {
    const out: InvalidField[] = [];
    for (const [field, reason] of this.reasons) {
      if (out.length >= MAX_INVALID_FIELDS) break;
      out.push({ field, reason });
    }
    return out;
  }
}

/** Fails with UNKNOWN_FIELD for every key of `raw` that is not in `allowed`. */
export function rejectUnknownFields(
  raw: RawRecord,
  allowed: readonly string[],
  c: FieldCollector,
  prefix = '',
): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) c.unknownField(prefix + key);
  }
}

/** String of `min` to `max` characters. Returns undefined (and records why) when invalid. */
export function requireString(
  raw: RawRecord,
  key: string,
  min: number,
  max: number,
  c: FieldCollector,
  options: { readonly prefix?: string; readonly required?: boolean } = {},
): string | undefined {
  const { prefix = '', required = true } = options;
  const v = raw[key];
  const path = prefix + key;
  if (v === undefined) {
    if (required) c.fail(path, 'MISSING_FIELD');
    return undefined;
  }
  if (typeof v !== 'string') {
    c.fail(path, 'WRONG_TYPE');
    return undefined;
  }
  if (v.length < min || v.length > max) {
    c.fail(path, 'OUT_OF_RANGE');
    return undefined;
  }
  return v;
}

/** `idempotencyKey`: required string of 1 to 128 characters. Never generated here. */
export function requireIdempotencyKey(raw: RawRecord, c: FieldCollector): string | undefined {
  return requireString(raw, 'idempotencyKey', IDEMPOTENCY_KEY_MIN, IDEMPOTENCY_KEY_MAX, c);
}

/** ISO 8601 date-time string (offset optional). */
export function requireIsoDateTime(
  raw: RawRecord,
  key: string,
  c: FieldCollector,
  required = true,
): string | undefined {
  const v = requireString(raw, key, 1, TIME_MAX, c, { required });
  if (v === undefined) return undefined;
  if (!ISO_DATE_TIME_RE.test(v)) {
    c.fail(key, 'INVALID_FORMAT');
    return undefined;
  }
  return v;
}

/** Array of strings, each of 1 to `itemMax` characters, with `min` to `max` items. */
export function requireStringArray(
  raw: RawRecord,
  key: string,
  min: number,
  max: number,
  itemMax: number,
  c: FieldCollector,
  required = true,
): string[] | undefined {
  const v = raw[key];
  if (v === undefined) {
    if (required) c.fail(key, 'MISSING_FIELD');
    return undefined;
  }
  if (!Array.isArray(v)) {
    c.fail(key, 'WRONG_TYPE');
    return undefined;
  }
  if (v.length < min || v.length > max) {
    c.fail(key, 'OUT_OF_RANGE');
    return undefined;
  }
  let good = true;
  v.forEach((item: unknown, i) => {
    if (typeof item !== 'string') {
      c.fail(`${key}[${i}]`, 'WRONG_TYPE');
      good = false;
    } else if (item.length < 1 || item.length > itemMax) {
      c.fail(`${key}[${i}]`, 'OUT_OF_RANGE');
      good = false;
    }
  });
  return good ? (v as string[]) : undefined;
}

/** Integer in [min, max]. */
export function requireInteger(
  raw: RawRecord,
  key: string,
  min: number,
  max: number,
  c: FieldCollector,
  required = true,
): number | undefined {
  const v = raw[key];
  if (v === undefined) {
    if (required) c.fail(key, 'MISSING_FIELD');
    return undefined;
  }
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    c.fail(key, 'WRONG_TYPE');
    return undefined;
  }
  if (v < min || v > max) {
    c.fail(key, 'OUT_OF_RANGE');
    return undefined;
  }
  return v;
}

/**
 * Runs one tool's validation. Rejects a non-object input and unknown fields, then calls `build`
 * to read and check each field. `build` returns the typed value, or undefined when it recorded
 * a failure. The outcome is ok only when nothing failed and `build` returned a value.
 */
export function collect<T>(
  input: unknown,
  allowed: readonly string[],
  build: (raw: RawRecord, c: FieldCollector) => T | undefined,
): ValidationOutcome<T> {
  const c = new FieldCollector();
  if (!isRecord(input)) {
    c.fail('(input)', 'WRONG_TYPE');
    return { ok: false, invalidFields: c.toInvalidFields() };
  }
  rejectUnknownFields(input, allowed, c);
  const value = build(input, c);
  if (c.failed || value === undefined) {
    if (!c.failed) c.fail('(input)', 'INVALID_FORMAT');
    return { ok: false, invalidFields: c.toInvalidFields() };
  }
  return { ok: true, value };
}
