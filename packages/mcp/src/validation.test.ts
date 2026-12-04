import { describe, expect, it } from 'vitest';
import {
  collect,
  FieldCollector,
  MAX_INVALID_FIELDS,
  rejectUnknownFields,
  requireIdempotencyKey,
  requireInteger,
  requireIsoDateTime,
  requireString,
  requireStringArray,
} from './validation.js';
import { TOOL_REGISTRY } from './tool-registry.js';

describe('FieldCollector', () => {
  it('keeps the first reason per field and caps the report at 50 entries', () => {
    const c = new FieldCollector();
    c.fail('a', 'FIRST');
    c.fail('a', 'SECOND');
    for (let i = 0; i < 80; i++) c.fail(`f${i}`, 'X');
    expect(c.reasons.get('a')).toBe('FIRST');
    expect(c.toInvalidFields()).toHaveLength(MAX_INVALID_FIELDS);
    expect(c.toInvalidFields()[0]).toEqual({ field: 'a', reason: 'FIRST' });
  });
});

describe('validation primitives', () => {
  it('requireString reports missing, wrong type and out of range', () => {
    const c = new FieldCollector();
    expect(requireString({}, 'a', 1, 3, c)).toBeUndefined();
    expect(requireString({ b: 1 }, 'b', 1, 3, c)).toBeUndefined();
    expect(requireString({ c: '' }, 'c', 1, 3, c)).toBeUndefined();
    expect(requireString({ d: 'abcd' }, 'd', 1, 3, c)).toBeUndefined();
    expect(Object.fromEntries(c.reasons)).toEqual({
      a: 'MISSING_FIELD',
      b: 'WRONG_TYPE',
      c: 'OUT_OF_RANGE',
      d: 'OUT_OF_RANGE',
    });
  });

  it('requireString accepts an absent optional field and honors the prefix', () => {
    const c = new FieldCollector();
    expect(requireString({}, 'a', 1, 3, c, { required: false })).toBeUndefined();
    expect(c.failed).toBe(false);
    requireString({}, 'name', 1, 3, c, { prefix: 'customer.' });
    expect(c.reasons.get('customer.name')).toBe('MISSING_FIELD');
  });

  it('requireIdempotencyKey enforces 1 to 128 characters', () => {
    const ok = new FieldCollector();
    expect(requireIdempotencyKey({ idempotencyKey: 'k'.repeat(128) }, ok)).toHaveLength(128);
    expect(ok.failed).toBe(false);
    const bad = new FieldCollector();
    expect(requireIdempotencyKey({ idempotencyKey: 'k'.repeat(129) }, bad)).toBeUndefined();
    expect(bad.reasons.get('idempotencyKey')).toBe('OUT_OF_RANGE');
  });

  it('rejectUnknownFields names each unknown key with a prefix', () => {
    const c = new FieldCollector();
    rejectUnknownFields({ a: 1, z: 2 }, ['a'], c, 'p.');
    expect(Object.fromEntries(c.reasons)).toEqual({ 'p.z': 'UNKNOWN_FIELD' });
  });

  it('requireIsoDateTime accepts offset and local forms and rejects others', () => {
    for (const v of ['2026-12-08T10:00:00+01:00', '2026-12-08T10:00Z', '2026-12-08T10:00:00']) {
      const c = new FieldCollector();
      expect(requireIsoDateTime({ t: v }, 't', c)).toBe(v);
    }
    const c = new FieldCollector();
    expect(requireIsoDateTime({ t: '2026-12-08' }, 't', c)).toBeUndefined();
    expect(c.reasons.get('t')).toBe('INVALID_FORMAT');
  });

  it('requireStringArray names the bad element', () => {
    const c = new FieldCollector();
    expect(requireStringArray({ a: ['x', 5] }, 'a', 1, 3, 5, c)).toBeUndefined();
    expect(c.reasons.get('a[1]')).toBe('WRONG_TYPE');
  });

  it('requireInteger rejects non-integers and out-of-range numbers', () => {
    const c = new FieldCollector();
    requireInteger({ a: 1.5 }, 'a', 1, 5, c);
    requireInteger({ b: 9 }, 'b', 1, 5, c);
    expect(Object.fromEntries(c.reasons)).toEqual({ a: 'WRONG_TYPE', b: 'OUT_OF_RANGE' });
  });

  it('collect rejects non-object input and reports ok with a value otherwise', () => {
    expect(collect('x', [], () => ({})).invalidFields).toEqual([
      { field: '(input)', reason: 'WRONG_TYPE' },
    ]);
    expect(collect({ a: 1 }, ['a'], (raw) => raw['a'])).toEqual({ ok: true, value: 1 });
  });
});

describe('validation report cap', () => {
  it('reports 50 entries when more than 50 fields are invalid', () => {
    const tool = TOOL_REGISTRY.find((t) => t.name === 'get_availability')!;
    const extra = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`extra${i}`, i]));
    const res = tool.validate({ ...extra });
    expect(res.ok).toBe(false);
    expect(res.invalidFields).toHaveLength(50);
  });
});
