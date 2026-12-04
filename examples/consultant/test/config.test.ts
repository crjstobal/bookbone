import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConsoleEmailAdapter, MemoryStorageAdapter, createEngine } from '@bookbone/core';
import type { EngineConfig, IanaZone, StaffMemberId } from '@bookbone/core';
import { describe, expect, it } from 'vitest';
import { FixedClock } from '../src/clocks.js';
import { catalogPresentation, engineConfig } from '../src/bookbone.config.js';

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

describe('consultant engineConfig', () => {
  it('is accepted by loadConfig (Req 1.1)', async () => {
    const result = await load(engineConfig);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(engineConfig);
  });

  it('rejects an invalid zone and an unknown eligible staff member', async () => {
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

  it('has the specified services, eligible staff and zone (Req 1.2)', () => {
    expect(engineConfig.businessTimeZone).toBe('America/Los_Angeles');
    expect(serviceById('intro-call')).toMatchObject({
      durationMinutes: 30,
      bufferMinutes: 0,
      eligibleStaff: ['priya', 'tom'],
    });
    expect(serviceById('strategy-session')).toMatchObject({
      durationMinutes: 60,
      bufferMinutes: 15,
      eligibleStaff: ['priya'],
    });
    expect(serviceById('workshop')).toMatchObject({
      durationMinutes: 90,
      bufferMinutes: 15,
      eligibleStaff: ['tom'],
    });
  });

  it('gives both consultants Monday to Friday hours with a lunch gap (Req 1.3)', () => {
    for (const member of engineConfig.staff) {
      expect([...new Set(member.workingHours.map((w) => w.dayOfWeek))].sort()).toEqual([
        1, 2, 3, 4, 5,
      ]);
      for (const w of member.workingHours) {
        expect(w.startLocalTime >= '12:00' || w.endLocalTime <= '13:00').toBe(true);
        expect(w.startLocalTime < '12:00' ? w.endLocalTime <= '12:00' : true).toBe(true);
      }
    }
  });

  it('has the holiday, time off and limits (Req 1.3)', () => {
    expect(engineConfig.holidays.map((h) => h.date)).toContain('2026-12-25');
    const tom = engineConfig.staff.find((s) => s.id === 'tom');
    expect(tom?.timeOff).toEqual([{ startDate: '2026-12-14', endDate: '2026-12-15' }]);
    expect(engineConfig).toMatchObject({
      minimumLeadTimeMinutes: 240,
      holdDurationMinutes: 20,
      cancellationDeadlineMinutes: 1440,
    });
  });

  it('exposes presentation for every service and staff member (Req 1.5)', () => {
    for (const s of engineConfig.services) expect(catalogPresentation.services[s.id]).toBeDefined();
    for (const s of engineConfig.staff) expect(catalogPresentation.staff[s.id]).toBeDefined();
  });

  it('contains only @example.com emails and no secret-like strings (Req 1.4)', () => {
    for (const file of ['bookbone.config.ts', 'presentation.ts']) {
      const text = source(file);
      for (const email of text.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? []) {
        expect(email.endsWith('@example.com')).toBe(true);
      }
      expect(text).not.toMatch(/sk_(live|test)_|AKIA[0-9A-Z]{16}|whsec_/);
    }
  });
});
