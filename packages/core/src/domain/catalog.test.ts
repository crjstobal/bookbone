import { describe, expect, it } from 'vitest';

import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { loadConfig } from './catalog.js';

type Cfg = Record<string, unknown>;

function validConfig(): Cfg {
  return {
    businessTimeZone: 'Europe/Madrid',
    staff: [
      {
        id: 'a',
        capacity: 1,
        workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '17:00' }],
        timeOff: [],
      },
      { id: 'b', capacity: 1, workingHours: [], timeOff: [] },
    ],
    services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
    holidays: [],
    minimumLeadTimeMinutes: 60,
    holdDurationMinutes: 10,
    maxConfirmationAttempts: 5,
    idempotencyKeyRetentionMinutes: 1440,
  };
}

function withService(patch: Cfg): Cfg {
  const c = validConfig();
  c.services = [{ ...(c.services as Cfg[])[0], ...patch }];
  return c;
}

function withStaff(patch: Cfg): Cfg {
  const c = validConfig();
  const staff = c.staff as Cfg[];
  staff[0] = { ...staff[0], ...patch };
  return c;
}

async function run(input: unknown) {
  const storage = new MemoryStorageAdapter();
  const result = await loadConfig(storage, input);
  return { result, stored: await storage.getConfig() };
}

async function expectAccepted(input: unknown) {
  const { result, stored } = await run(input);
  expect(result.ok).toBe(true);
  expect(stored).toBeDefined();
}

async function expectRejected(input: unknown, field: string) {
  const { result, stored } = await run(input);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(result.error.details?.['field']).toBe(field);
  }
  expect(stored).toBeUndefined();
}

describe('loadConfig boundaries', () => {
  it('accepts a valid configuration and stores it', async () => {
    await expectAccepted(validConfig());
  });

  it.each([
    [0, false],
    [1, true],
    [1440, true],
    [1441, false],
  ])('service duration %i accepted=%s (Req 5.6)', async (d, ok) => {
    const c = withService({ durationMinutes: d });
    if (ok) await expectAccepted(c);
    else await expectRejected(c, 'durationMinutes');
  });

  it.each([
    [-1, false],
    [0, true],
    [1440, true],
    [1441, false],
  ])('service buffer %i accepted=%s (Req 5.7)', async (b, ok) => {
    const c = withService({ bufferMinutes: b });
    if (ok) await expectAccepted(c);
    else await expectRejected(c, 'bufferMinutes');
  });

  it('rejects empty and duplicate eligible staff (Req 5.9)', async () => {
    await expectRejected(withService({ eligibleStaff: [] }), 'eligibleStaff');
    await expectRejected(withService({ eligibleStaff: ['a', 'a'] }), 'eligibleStaff');
  });

  it('rejects missing eligible staff field', async () => {
    await expectRejected(withService({ eligibleStaff: undefined }), 'eligibleStaff');
  });

  it('rejects unknown staff reference (Req 5.9)', async () => {
    await expectRejected(withService({ eligibleStaff: ['a', 'ghost'] }), 'eligibleStaff');
  });

  it.each(['Europe/Madird', 'Mars/Olympus', '', 'madrid', 'UTC+2'])(
    'rejects zone %j (Req 1.2)',
    async (zone) => {
      const c = validConfig();
      c.businessTimeZone = zone;
      await expectRejected(c, 'businessTimeZone');
    },
  );

  it('rejects a missing zone', async () => {
    const c = validConfig();
    delete c.businessTimeZone;
    await expectRejected(c, 'businessTimeZone');
  });

  it.each([
    [undefined, true],
    [0, false],
    [1, true],
    [100, true],
    [101, false],
  ])('maxConfirmationAttempts %s accepted=%s (Req 8.12)', async (n, ok) => {
    const c = validConfig();
    if (n === undefined) delete c.maxConfirmationAttempts;
    else c.maxConfirmationAttempts = n;
    if (ok) await expectAccepted(c);
    else await expectRejected(c, 'maxConfirmationAttempts');
  });

  it('defaults maxConfirmationAttempts to 5 when absent', async () => {
    const c = validConfig();
    delete c.maxConfirmationAttempts;
    const { stored } = await run(c);
    expect(stored?.maxConfirmationAttempts).toBe(5);
  });

  it.each([
    [0, false],
    [1, true],
    [10080, true],
    [10081, false],
  ])('idempotency retention %i accepted=%s (Req 14.10)', async (n, ok) => {
    const c = validConfig();
    c.idempotencyKeyRetentionMinutes = n;
    if (ok) await expectAccepted(c);
    else await expectRejected(c, 'idempotencyKeyRetentionMinutes');
  });

  it.each([
    [-1, false],
    [0, true],
    [525600, true],
    [525601, false],
  ])('minimum lead time %i accepted=%s (Req 8.13)', async (n, ok) => {
    const c = validConfig();
    c.minimumLeadTimeMinutes = n;
    if (ok) await expectAccepted(c);
    else await expectRejected(c, 'minimumLeadTimeMinutes');
  });

  it('rejects reversed Time_Off and accepts a single day (Req 1.6)', async () => {
    await expectRejected(
      withStaff({ timeOff: [{ startDate: '2030-01-10', endDate: '2030-01-09' }] }),
      'timeOff',
    );
    await expectAccepted(
      withStaff({ timeOff: [{ startDate: '2030-01-10', endDate: '2030-01-10' }] }),
    );
  });

  it('rejects reversed and zero-length Working_Hours (Req 1.3)', async () => {
    await expectRejected(
      withStaff({
        workingHours: [{ dayOfWeek: 1, startLocalTime: '17:00', endLocalTime: '09:00' }],
      }),
      'workingHours',
    );
    await expectRejected(
      withStaff({
        workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '09:00' }],
      }),
      'workingHours',
    );
  });

  it('rejects overlapping Working_Hours but allows touching or other days (Req 1.3)', async () => {
    const mk = (d2: number, s2: string, e2: string) => [
      { dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '12:00' },
      { dayOfWeek: d2, startLocalTime: s2, endLocalTime: e2 },
    ];
    await expectRejected(withStaff({ workingHours: mk(1, '11:00', '14:00') }), 'workingHours');
    await expectAccepted(withStaff({ workingHours: mk(1, '12:00', '14:00') }));
    await expectAccepted(withStaff({ workingHours: mk(2, '11:00', '14:00') }));
  });

  it('rejects duplicate staff ids', async () => {
    const c = validConfig();
    (c.staff as Cfg[])[1] = { id: 'a', capacity: 1, workingHours: [], timeOff: [] };
    await expectRejected(c, 'id');
  });
});

describe('loadConfig rejection keeps the previous configuration', () => {
  it('leaves the stored config unchanged after a rejected load (Req 1.2, 5.6)', async () => {
    const storage = new MemoryStorageAdapter();
    const first = await loadConfig(storage, validConfig());
    expect(first.ok).toBe(true);
    const before = await storage.getConfig();

    const bad = withService({ durationMinutes: 1441 });
    bad.holdDurationMinutes = 99;
    const second = await loadConfig(storage, bad);
    expect(second.ok).toBe(false);

    expect(await storage.getConfig()).toEqual(before);
  });
});
