import fc from 'fast-check';
import type { EngineConfig, IanaZone, StaffMemberId } from '@bookbone/core';
import { describe, expect, it } from 'vitest';
import { engineConfig } from '../src/bookbone.config.js';
import { createLocalRuntime } from '../src/runtime.js';

function load(input: unknown) {
  return createLocalRuntime().engine.loadConfig(input);
}

function staffById(id: string) {
  const member = engineConfig.staff.find((s) => s.id === id);
  if (!member) throw new Error(`staff ${id} missing from engineConfig`);
  return member;
}

function serviceById(id: string) {
  const service = engineConfig.services.find((s) => s.id === id);
  if (!service) throw new Error(`service ${id} missing from engineConfig`);
  return service;
}

describe('barbershop engineConfig', () => {
  it('is accepted by loadConfig and returned unchanged (Req 2.8)', async () => {
    const result = await load(engineConfig);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(engineConfig);
  });

  it('rejects an invalid IANA zone with VALIDATION_ERROR (Req 2.9)', async () => {
    const bad: EngineConfig = {
      ...engineConfig,
      businessTimeZone: 'Mars/Olympus_Mons' as IanaZone,
    };
    const result = await load(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects an eligibleStaff entry naming a nonexistent staff member (Req 2.9)', async () => {
    const [first, ...rest] = engineConfig.services;
    if (!first) throw new Error('no services');
    const bad: EngineConfig = {
      ...engineConfig,
      services: [
        { ...first, eligibleStaff: [...first.eligibleStaff, 'ghost' as StaffMemberId] },
        ...rest,
      ],
    };
    const result = await load(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
  });

  it('is closed on Sunday (0) and Monday (1) for every staff member (Req 2.5)', () => {
    for (const member of engineConfig.staff) {
      const days = new Set(member.workingHours.map((w) => w.dayOfWeek));
      expect(days.has(0), `${member.id} works Sunday`).toBe(false);
      expect(days.has(1), `${member.id} works Monday`).toBe(false);
    }
  });

  it('gives marco two intervals on each working day (Req 2.5)', () => {
    const marco = staffById('marco');
    const perDay = new Map<number, number>();
    for (const w of marco.workingHours) {
      perDay.set(w.dayOfWeek, (perDay.get(w.dayOfWeek) ?? 0) + 1);
    }
    expect(perDay.size).toBeGreaterThan(0);
    for (const [day, count] of perDay) expect(count, `day ${day}`).toBe(2);
  });

  it('gives lucia and diego one interval per working day on different day sets (Req 2.5)', () => {
    const daysOf = (id: string) => {
      const days = staffById(id).workingHours.map((w) => w.dayOfWeek);
      expect(new Set(days).size).toBe(days.length);
      return [...days].sort().join(',');
    };
    expect(daysOf('lucia')).not.toBe(daysOf('diego'));
  });

  it('shares at least two eligible staff between mens-cut and beard-trim (Req 2.3)', () => {
    const beard = new Set<string>(serviceById('beard-trim').eligibleStaff);
    const shared = serviceById('mens-cut').eligibleStaff.filter((s) => beard.has(s));
    expect(shared.length).toBeGreaterThanOrEqual(2);
  });

  it('has the specified service timings and staff capacity (Req 2.3, 2.4)', () => {
    expect(serviceById('mens-cut')).toMatchObject({ durationMinutes: 15, bufferMinutes: 5 });
    expect(serviceById('beard-trim')).toMatchObject({ durationMinutes: 15, bufferMinutes: 5 });
    expect(serviceById('color')).toMatchObject({ durationMinutes: 60, bufferMinutes: 10 });
    expect(serviceById('mens-cut').eligibleStaff).toHaveLength(3);
    expect(serviceById('beard-trim').eligibleStaff).toHaveLength(2);
    expect(serviceById('color').eligibleStaff).toHaveLength(2);
    expect(engineConfig.staff.map((s) => s.id).sort()).toEqual(['diego', 'lucia', 'marco']);
    for (const member of engineConfig.staff) expect(member.capacity).toBe(1);
  });

  it('has time off, four or more holidays including 2026-12-08, and the specified limits (Req 2.6, 2.7)', () => {
    expect(engineConfig.staff.some((s) => s.timeOff.length > 0)).toBe(true);
    expect(engineConfig.holidays.length).toBeGreaterThanOrEqual(4);
    expect(engineConfig.holidays.map((h) => h.date)).toContain('2026-12-08');
    expect(engineConfig.businessTimeZone).toBe('Europe/Madrid');
    expect(engineConfig).toMatchObject({
      minimumLeadTimeMinutes: 60,
      holdDurationMinutes: 15,
      maxConfirmationAttempts: 5,
      cancellationDeadlineMinutes: 120,
      idempotencyKeyRetentionMinutes: 1440,
    });
  });
});

type Staff = EngineConfig['staff'][number];

const byJson = (a: unknown, b: unknown): number => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Full-length shuffle of `items` (every element exactly once, any order). */
function permutationOf<T>(items: readonly T[]): fc.Arbitrary<T[]> {
  return fc.shuffledSubarray([...items], { minLength: items.length, maxLength: items.length });
}

/** Order-insensitive normal form of the arrays the property permutes. */
function canonical(config: EngineConfig) {
  return {
    ...config,
    services: [...config.services].sort(byJson),
    holidays: [...config.holidays].sort(byJson),
    staff: config.staff
      .map((s) => ({
        ...s,
        workingHours: [...s.workingHours].sort(byJson),
        timeOff: [...s.timeOff].sort(byJson),
      }))
      .sort(byJson),
  };
}

const permutedConfig: fc.Arbitrary<EngineConfig> = fc
  .tuple(
    permutationOf(engineConfig.services),
    permutationOf(engineConfig.holidays),
    fc.tuple(
      ...engineConfig.staff.map((s) =>
        fc.tuple(permutationOf(s.workingHours), permutationOf(s.timeOff)),
      ),
    ),
    permutationOf(engineConfig.staff.map((_, i) => i)),
  )
  .map(([services, holidays, perStaff, staffOrder]) => {
    const staff: Staff[] = engineConfig.staff.map((s, i) => {
      const [workingHours, timeOff] = perStaff[i] ?? [s.workingHours, s.timeOff];
      return { ...s, workingHours, timeOff };
    });
    return { ...engineConfig, services, holidays, staff: staffOrder.map((i) => staff[i] as Staff) };
  });

describe("Feature: barbershop-example, Property 1: The example's EngineConfig always passes engine validation", () => {
  it('**Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.7, 2.8** reordering arrays keeps loadConfig ok and the content equal as a set', async () => {
    await fc.assert(
      fc.asyncProperty(permutedConfig, async (permuted) => {
        const result = await load(permuted);
        expect(result.ok).toBe(true);
        if (result.ok) expect(canonical(result.value)).toEqual(canonical(engineConfig));
      }),
      { numRuns: 100 },
    );
  });
});
