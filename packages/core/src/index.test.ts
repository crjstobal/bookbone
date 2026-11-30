import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BOOKBONE_CORE_VERSION } from './index.js';

describe('scaffold', () => {
  it('exports a version', () => {
    expect(BOOKBONE_CORE_VERSION).toBe('0.1.0');
  });

  it('runs property tests (fast-check is wired up)', () => {
    fc.assert(fc.property(fc.integer(), (n) => n + 0 === n));
  });
});
