import { existsSync, statSync } from 'node:fs';
import { dirname, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { branding, catalogPresentation, engineConfig } from '../src/bookbone.config.js';

const exampleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Returns identifiers in `left` that are missing from `right`. */
function missing(left: readonly string[], right: readonly string[]): string[] {
  const set = new Set(right);
  return left.filter((id) => !set.has(id));
}

describe('catalog presentation consistency', () => {
  const serviceIds = engineConfig.services.map((s) => String(s.id));
  const staffIds = engineConfig.staff.map((s) => String(s.id));

  it('has a presentation entry for every engine service', () => {
    const absent = missing(serviceIds, Object.keys(catalogPresentation.services));
    expect(absent, `services without presentation: ${absent.join(', ')}`).toEqual([]);
  });

  it('has a presentation entry for every engine staff member', () => {
    const absent = missing(staffIds, Object.keys(catalogPresentation.staff));
    expect(absent, `staff without presentation: ${absent.join(', ')}`).toEqual([]);
  });

  it('has no presentation entry for an unknown service', () => {
    const extra = missing(Object.keys(catalogPresentation.services), serviceIds);
    expect(extra, `presentation for unknown services: ${extra.join(', ')}`).toEqual([]);
  });

  it('has no presentation entry for an unknown staff member', () => {
    const extra = missing(Object.keys(catalogPresentation.staff), staffIds);
    expect(extra, `presentation for unknown staff: ${extra.join(', ')}`).toEqual([]);
  });

  it('gives every service a name, description and priced currency', () => {
    for (const [id, p] of Object.entries(catalogPresentation.services)) {
      expect(p.displayName, id).not.toBe('');
      expect(p.shortDescription, id).not.toBe('');
      expect(p.displayPrice.currency, id).toMatch(/^[A-Z]{3}$/);
      expect(p.displayPrice.amount, id).toBeGreaterThan(0);
    }
    for (const [id, p] of Object.entries(catalogPresentation.staff)) {
      expect(p.displayName, id).not.toBe('');
    }
  });
});

describe('branding', () => {
  it('defines non-empty business name and tagline', () => {
    expect(branding.businessName).not.toBe('');
    expect(branding.tagline).not.toBe('');
  });

  it.each(['primaryColor', 'secondaryColor', 'accentColor'] as const)(
    '%s matches #RRGGBB',
    (key) => {
      expect(branding[key]).toMatch(/^#[0-9A-Fa-f]{6}$/);
    },
  );

  it('points the logo path to an existing file inside the example', () => {
    const logo = resolve(exampleRoot, branding.logoPath);
    const rel = relative(exampleRoot, logo);
    expect(rel.startsWith('..') || isAbsolute(rel)).toBe(false);
    expect(existsSync(logo), `missing logo file: ${branding.logoPath}`).toBe(true);
    expect(statSync(logo).isFile()).toBe(true);
  });
});

describe('engine config separation', () => {
  const allowedTop = [
    'businessTimeZone',
    'services',
    'staff',
    'holidays',
    'minimumLeadTimeMinutes',
    'holdDurationMinutes',
    'maxConfirmationAttempts',
    'cancellationDeadlineMinutes',
    'idempotencyKeyRetentionMinutes',
  ];
  const allowedService = ['id', 'durationMinutes', 'bufferMinutes', 'eligibleStaff'];
  const allowedStaff = ['id', 'capacity', 'workingHours', 'timeOff'];

  it('contains no field outside the EngineConfig shape', () => {
    expect(Object.keys(engineConfig).filter((k) => !allowedTop.includes(k))).toEqual([]);
    for (const s of engineConfig.services) {
      expect(Object.keys(s).filter((k) => !allowedService.includes(k))).toEqual([]);
    }
    for (const s of engineConfig.staff) {
      expect(Object.keys(s).filter((k) => !allowedStaff.includes(k))).toEqual([]);
    }
  });

  it('carries no price or color anywhere in the serialized engine config', () => {
    const json = JSON.stringify(engineConfig).toLowerCase();
    expect(json).not.toMatch(/price|color":|"#[0-9a-f]{6}"|currency|logo/);
  });
});
