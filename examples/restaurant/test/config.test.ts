import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConsoleEmailAdapter, MemoryStorageAdapter, createEngine } from '@bookbone/core';
import type { EngineConfig, IanaZone, StaffMemberId } from '@bookbone/core';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../src/clocks.js';
import { branding, catalogPresentation, engineConfig } from '../src/bookbone.config.js';

function load(input: unknown) {
  const clock = new FixedClock();
  const storage = new MemoryStorageAdapter({ clock });
  const engine = createEngine({
    storage,
    clock,
    email: new ConsoleEmailAdapter(),
    ownerCredential: 'test-owner-credential',
  });
  return engine.loadConfig(input);
}

function serviceById(id: string) {
  const service = engineConfig.services.find((s) => s.id === id);
  if (!service) throw new Error(`service ${id} missing from engineConfig`);
  return service;
}

function source(file: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8');
}

describe('restaurant engineConfig', () => {
  it('is accepted by loadConfig (Req 1.5)', async () => {
    const result = await load(engineConfig);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(engineConfig);
  });

  it('rejects an invalid zone and an unknown eligible table', async () => {
    const badZone = await load({
      ...engineConfig,
      businessTimeZone: 'Mars/Olympus_Mons' as IanaZone,
    });
    expect(badZone.ok).toBe(false);
    const [first, ...rest] = engineConfig.services;
    if (!first) throw new Error('no services');
    const bad: EngineConfig = {
      ...engineConfig,
      services: [
        { ...first, eligibleStaff: [...first.eligibleStaff, 'ghost' as StaffMemberId] },
        ...rest,
      ],
    };
    const badStaff = await load(bad);
    expect(badStaff.ok).toBe(false);
  });

  it('defines eight capacity-1 tables in Asia/Tokyo (Req 1.1)', () => {
    expect(engineConfig.businessTimeZone).toBe('Asia/Tokyo');
    expect(engineConfig.staff.map((s) => s.id)).toEqual([
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
      't7',
      't8',
    ]);
    for (const s of engineConfig.staff) expect(s.capacity).toBe(1);
  });

  it('has the specified party services and eligible tables (Req 1.2)', () => {
    expect(serviceById('party-of-2')).toMatchObject({
      durationMinutes: 90,
      bufferMinutes: 15,
      eligibleStaff: ['t1', 't2', 't3', 't4', 't5', 't6'],
    });
    expect(serviceById('party-of-4')).toMatchObject({
      durationMinutes: 105,
      bufferMinutes: 15,
      eligibleStaff: ['t5', 't6', 't7'],
    });
    expect(serviceById('party-of-6')).toMatchObject({
      durationMinutes: 120,
      bufferMinutes: 15,
      eligibleStaff: ['t7', 't8'],
    });
  });

  it('gives every table two service periods Tuesday to Sunday and none on Monday (Req 1.3)', () => {
    for (const member of engineConfig.staff) {
      expect(member.workingHours.some((w) => w.dayOfWeek === 1)).toBe(false);
      expect([...new Set(member.workingHours.map((w) => w.dayOfWeek))].sort()).toEqual([
        0, 2, 3, 4, 5, 6,
      ]);
      for (const day of [0, 2, 3, 4, 5, 6]) {
        const intervals = member.workingHours
          .filter((w) => w.dayOfWeek === day)
          .map((w) => [w.startLocalTime, w.endLocalTime]);
        expect(intervals).toEqual([
          ['11:30', '14:30'],
          ['17:30', '22:00'],
        ]);
      }
    }
  });

  it('has a holiday and the lead time, hold and cancellation limits (Req 1.4)', () => {
    expect(engineConfig.holidays).toHaveLength(1);
    expect(engineConfig).toMatchObject({
      minimumLeadTimeMinutes: 120,
      holdDurationMinutes: 15,
      cancellationDeadlineMinutes: 240,
    });
  });

  it('exposes presentation and branding as siblings of engineConfig (Req 1.6)', () => {
    for (const s of engineConfig.services) {
      expect(catalogPresentation.services[s.id]?.partySizeLabel).toBeTruthy();
    }
    for (const s of engineConfig.staff) {
      expect(catalogPresentation.staff[s.id]?.seats).toBeGreaterThan(0);
    }
    expect(catalogPresentation.staff['t3' as StaffMemberId]?.displayName).toBe(
      'Table 3 (window, seats 2)',
    );
    expect(branding.businessName).toBe('Nori Dining');
    expect(
      readFileSync(fileURLToPath(new URL(`../${branding.logoPath}`, import.meta.url)), 'utf8'),
    ).toContain('<svg');
    expect(Object.keys(engineConfig)).not.toContain('catalogPresentation');
    expect(Object.keys(engineConfig)).not.toContain('branding');
  });

  it('contains only @example.com emails and no secret-like strings', () => {
    for (const file of ['bookbone.config.ts', 'presentation.ts']) {
      const text = source(file);
      for (const email of text.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? []) {
        expect(email.endsWith('@example.com')).toBe(true);
      }
      expect(text).not.toMatch(/sk_(live|test)_|AKIA[0-9A-Z]{16}|whsec_/);
    }
  });
});
