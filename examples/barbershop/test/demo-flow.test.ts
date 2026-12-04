import { describe, expect, it } from 'vitest';
import type { ServiceId, Slot, StaffMemberId } from '@bookbone/core';
import { engineConfig } from '../src/bookbone.config.js';
import { extractConfirmationCode } from '../src/capturing-email.js';
import { runDemoFlow } from '../src/demo-flow.js';
import { createLocalRuntime, type LocalRuntime } from '../src/runtime.js';
import { seedDemo } from '../src/seed.js';

const MENS_CUT = 'mens-cut' as ServiceId;
const BEARD_TRIM = 'beard-trim' as ServiceId;
const MARCO = 'marco' as StaffMemberId;

const CUSTOMER = { name: 'Test Cliente', email: 'test.cliente@example.com' };
const DEMO_EMAIL = 'gael.ficticio@example.com';
const OTHER_CUSTOMER = { name: 'Otro Cliente', email: 'otro.cliente@example.com' };

/** A runtime with the config loaded and the seed appointments booked. */
async function freshRuntime(): Promise<LocalRuntime> {
  const runtime = createLocalRuntime();
  const loaded = await runtime.engine.loadConfig(engineConfig);
  expect(loaded.ok).toBe(true);
  const seeded = await seedDemo(runtime.engine, runtime.ownerCredential);
  expect(seeded.ok).toBe(true);
  return runtime;
}

async function slotsOf(
  runtime: LocalRuntime,
  sequence: readonly ServiceId[],
  startDate: string,
  endDate: string,
  staffMemberId?: StaffMemberId,
): Promise<readonly Slot[]> {
  const result = await runtime.engine.getAvailability({
    serviceSequence: sequence,
    startDate,
    endDate,
    ...(staffMemberId === undefined ? {} : { staffMemberId }),
  });
  if (!result.ok) throw new Error(`getAvailability failed: ${result.error.code}`);
  return result.value;
}

function lastCodeFor(runtime: LocalRuntime, email: string, fromIndex: number): string {
  for (const message of runtime.capturingEmail.messages.slice(fromIndex)) {
    if (message.to !== email) continue;
    const code = extractConfirmationCode(message);
    if (code !== undefined) return code;
  }
  throw new Error('no confirmation code captured');
}

/** Creates a hold on `slot` for the customer and returns it with the index of the first new email. */
async function holdOn(runtime: LocalRuntime, slot: Slot, key: string, customer = CUSTOMER) {
  const emailIndex = runtime.capturingEmail.messages.length;
  const hold = await runtime.engine.createHold({
    serviceSequence: [MENS_CUT],
    start: slot.start,
    staffAssignments: slot.blocks.map((b) => b.staffMemberId),
    customer,
    idempotencyKey: key,
  });
  if (!hold.ok) throw new Error(`createHold failed: ${hold.error.code}`);
  return { hold: hold.value, emailIndex };
}

async function confirmedBooking(runtime: LocalRuntime, slot: Slot, key: string) {
  const { hold, emailIndex } = await holdOn(runtime, slot, key);
  const code = lastCodeFor(runtime, CUSTOMER.email, emailIndex);
  const confirmed = await runtime.engine.confirmHold({
    holdId: hold.holdId,
    confirmationCode: code,
    idempotencyKey: `${key}-confirm`,
  });
  if (!confirmed.ok || confirmed.value.managementToken === undefined) {
    throw new Error('confirmHold did not return a Management_Token');
  }
  return { bookingId: confirmed.value.bookingId, token: confirmed.value.managementToken };
}

/** Masks the random identifiers and secrets printed by the flow. */
function mask(text: string): string {
  return text
    .replace(/(Hold: )\S+/g, '$1<id>')
    .replace(/(Booking: )\S+/g, '$1<id>')
    .replace(/(Management_Token: )\S+/g, '$1<token>');
}

describe('availability', () => {
  it('is non-empty on an open Tuesday', async () => {
    const runtime = await freshRuntime();
    expect((await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15')).length).toBeGreaterThan(
      0,
    );
  });

  it('is empty on the closed Monday, the 2026-12-08 holiday and a Sunday', async () => {
    const runtime = await freshRuntime();
    for (const date of ['2026-12-07', '2026-12-08', '2026-12-13']) {
      expect(await slotsOf(runtime, [MENS_CUT], date, date), date).toEqual([]);
    }
  });

  it('excludes marco on his time off date 2026-12-24', async () => {
    const runtime = await freshRuntime();
    expect(await slotsOf(runtime, [MENS_CUT], '2026-12-24', '2026-12-24', MARCO)).toEqual([]);
    const others = await slotsOf(runtime, [MENS_CUT], '2026-12-24', '2026-12-24');
    expect(others.length).toBeGreaterThan(0);
    for (const slot of others) {
      expect(slot.blocks.every((b) => b.staffMemberId !== MARCO)).toBe(true);
    }
  });
});

describe('hold and confirmation', () => {
  it('is not a booking until confirmHold gets the captured code; a wrong code is UNAUTHORIZED', async () => {
    const runtime = await freshRuntime();
    const [slot] = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15');
    expect(slot).toBeDefined();
    if (slot === undefined) return;
    const { hold, emailIndex } = await holdOn(runtime, slot, 'test-hold-1');
    expect(hold.status).not.toBe('confirmed');
    expect('bookingId' in hold).toBe(false);

    const wrong = await runtime.engine.confirmHold({
      holdId: hold.holdId,
      confirmationCode: 'AAAAAAAA',
      idempotencyKey: 'test-confirm-wrong',
    });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe('UNAUTHORIZED');

    const code = lastCodeFor(runtime, CUSTOMER.email, emailIndex);
    const right = await runtime.engine.confirmHold({
      holdId: hold.holdId,
      confirmationCode: code,
      idempotencyKey: 'test-confirm-right',
    });
    expect(right.ok).toBe(true);
    if (right.ok) expect(right.value.status).toBe('confirmed');
  });

  it('returns HOLD_EXPIRED after the hold duration and offers the slot again', async () => {
    const runtime = await freshRuntime();
    const [slot] = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15');
    if (slot === undefined) throw new Error('no slot');
    const staff = slot.blocks[0]?.staffMemberId;
    const { hold, emailIndex } = await holdOn(runtime, slot, 'test-hold-expire');
    const code = lastCodeFor(runtime, CUSTOMER.email, emailIndex);

    expect(runtime.clock.advance).toBeDefined();
    runtime.clock.advance?.((engineConfig.holdDurationMinutes + 1) * 60);

    const late = await runtime.engine.confirmHold({
      holdId: hold.holdId,
      confirmationCode: code,
      idempotencyKey: 'test-confirm-late',
    });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.code).toBe('HOLD_EXPIRED');

    const again = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15', staff);
    expect(again.some((s) => s.start === slot.start)).toBe(true);
  });
});

describe('reschedule and cancel with the Management_Token alone', () => {
  it('succeeds without the owner credential and offers the released slot again', async () => {
    const runtime = await freshRuntime();
    const slots = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-16');
    const first = slots[0];
    const later = slots.find((s) => s.start.slice(0, 10) !== first?.start.slice(0, 10));
    if (first === undefined || later === undefined) throw new Error('no slots');
    const { bookingId, token } = await confirmedBooking(runtime, first, 'test-mgmt');

    const moved = await runtime.engine.reschedule({
      bookingId,
      newStart: later.start,
      staffAssignments: later.blocks.map((b) => b.staffMemberId),
      idempotencyKey: 'test-reschedule',
      managementToken: token,
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.start).toBe(later.start);

    const cancelled = await runtime.engine.cancel({
      id: bookingId,
      idempotencyKey: 'test-cancel',
      managementToken: token,
    });
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(cancelled.value.status).toBe('cancelled');

    const movedStaff = moved.value.staffAssignments[0];
    const date = later.start.slice(0, 10);
    const offered = await slotsOf(runtime, [MENS_CUT], date, date, movedStaff);
    expect(offered.some((s) => s.start === later.start)).toBe(true);
  });
});

describe('multi-service booking and double booking', () => {
  it('books mens-cut then beard-trim with consecutive blocks', async () => {
    const runtime = await freshRuntime();
    const sequence = [MENS_CUT, BEARD_TRIM];
    const [slot] = await slotsOf(runtime, sequence, '2026-12-15', '2026-12-15');
    if (slot === undefined) throw new Error('no slot');
    expect(slot.blocks).toHaveLength(2);
    expect(slot.blocks[0]?.end).toBe(slot.blocks[1]?.start);

    const emailIndex = runtime.capturingEmail.messages.length;
    const hold = await runtime.engine.createHold({
      serviceSequence: sequence,
      start: slot.start,
      staffAssignments: slot.blocks.map((b) => b.staffMemberId),
      customer: CUSTOMER,
      idempotencyKey: 'test-multi-hold',
    });
    expect(hold.ok).toBe(true);
    if (!hold.ok) return;
    const confirmed = await runtime.engine.confirmHold({
      holdId: hold.value.holdId,
      confirmationCode: lastCodeFor(runtime, CUSTOMER.email, emailIndex),
      idempotencyKey: 'test-multi-confirm',
    });
    expect(confirmed.ok).toBe(true);
  });

  it('rejects an overlapping hold with SLOT_UNAVAILABLE and leaves availability unchanged', async () => {
    const runtime = await freshRuntime();
    const [slot] = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15');
    if (slot === undefined) throw new Error('no slot');
    const staff = slot.blocks[0]?.staffMemberId;
    await confirmedBooking(runtime, slot, 'test-dbl');

    const before = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15', staff);
    expect(before.some((s) => s.start === slot.start)).toBe(false);

    const rival = await runtime.engine.createHold({
      serviceSequence: [MENS_CUT],
      start: slot.start,
      staffAssignments: slot.blocks.map((b) => b.staffMemberId),
      customer: OTHER_CUSTOMER,
      idempotencyKey: 'test-dbl-rival',
    });
    expect(rival.ok).toBe(false);
    if (!rival.ok) expect(rival.error.code).toBe('SLOT_UNAVAILABLE');

    const after = await slotsOf(runtime, [MENS_CUT], '2026-12-15', '2026-12-15', staff);
    expect(after.map((s) => s.start)).toEqual(before.map((s) => s.start));
  });
});

describe('runDemoFlow', () => {
  it('completes every step, shows SLOT_UNAVAILABLE and cancelled, and never prints the owner credential', async () => {
    const runtime = createLocalRuntime();
    const report = await runDemoFlow(runtime);
    const text = report.steps.map((s) => `${s.title}\n${s.detail}`).join('\n');
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
    expect(report.allOk).toBe(true);
    expect(report.steps).toHaveLength(8);
    expect(text).toContain('SLOT_UNAVAILABLE');
    expect(text).toContain('cancelled');
    expect(text).not.toContain(runtime.ownerCredential);
  });

  it('attributes to each step only the emails it sent, and none for the seed appointments', async () => {
    const runtime = createLocalRuntime({ quietEmail: true });
    const report = await runDemoFlow(runtime);
    expect(report.allOk).toBe(true);
    const counts = report.steps.map((s) => s.emails.length);
    expect(counts[0]).toBe(0);
    expect(counts[1]).toBe(0);
    expect(counts[2]).toBe(1);
    expect(counts[7]).toBe(0);
    const attributed = report.steps.flatMap((s) => s.emails);
    expect(attributed.length).toBeGreaterThan(0);
    const seedCount = runtime.capturingEmail.messages.length - attributed.length;
    expect(seedCount).toBeGreaterThan(0);
    expect(attributed.map((m) => m.sentAt)).toEqual(
      runtime.capturingEmail.messages.slice(seedCount).map((m) => m.sentAt),
    );
    expect(report.steps[2]?.emails[0]?.to).toBe(DEMO_EMAIL);
  });
  it('is deterministic under the fixed clock once random values are masked', async () => {
    const first = await runDemoFlow(createLocalRuntime());
    const second = await runDemoFlow(createLocalRuntime());
    expect(first.allOk && second.allOk).toBe(true);
    const render = (r: typeof first): string[] =>
      r.steps.map((s) => `${s.ok}|${s.title}|${mask(s.detail)}`);
    expect(render(first)).toEqual(render(second));
  });
});

/**
 * Replaces the random values the flow prints (Hold and Booking identifiers, Confirmation_Codes,
 * Management_Tokens) with placeholders, so two runs can be compared.
 */
function redact(text: string): string {
  return text
    .replace(/\b(Hold|Booking|Management_Token|Confirmation_Code): \S+/g, '$1: <redacted>')
    .replace(/\b[A-HJ-NP-Z2-9]{8}\b/g, '<code>');
}

describe('Feature: barbershop-example, Property 2: The demo flow is deterministic under the Fixed Clock', () => {
  // There is no generated input, so this is a plain two-run test instead of fc.assert.
  it('**Validates: Requirements 8.6, 9.11** two runs on fresh runtimes at the same instant give the same redacted report', async () => {
    const first = await runDemoFlow(createLocalRuntime());
    const second = await runDemoFlow(createLocalRuntime());

    expect(first.steps.filter((s) => !s.ok)).toEqual([]);
    expect(second.steps.filter((s) => !s.ok)).toEqual([]);
    expect(second.steps).toHaveLength(first.steps.length);
    first.steps.forEach((step, i) => {
      const other = second.steps[i];
      expect(other?.title, `title of step ${i}`).toBe(step.title);
      expect(other?.ok, `ok of step ${i}`).toBe(step.ok);
      expect(redact(other?.detail ?? ''), `detail of step ${i}`).toBe(redact(step.detail));
    });

    const joined = first.steps.map((s) => `${s.title}\n${s.detail}`).join('\n');
    expect(joined).toContain('SLOT_UNAVAILABLE');
    expect(joined).toContain('cancelled');
  });
});
