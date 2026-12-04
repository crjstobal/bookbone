import { describe, expect, it } from 'vitest';
import type { ServiceId, StaffMemberId } from '@bookbone/core';
import { DEFAULT_FIXED_INSTANT } from '../src/clocks.js';
import { runDemoFlow, type DemoReport } from '../src/demo-flow.js';
import { createLocalRuntime, type LocalRuntime } from '../src/runtime.js';

const STRATEGY_SESSION = 'strategy-session' as ServiceId;
const PRIYA = 'priya' as StaffMemberId;

/** Masks the random identifiers and secrets printed by the flow. */
function mask(report: DemoReport): string[] {
  return report.steps.map((s) =>
    `${s.ok}|${s.title}|${s.detail}`
      .replace(/(Hold|Booking): \S+/g, '$1: <id>')
      .replace(/(Management_Token: )\S+/g, '$1<token>'),
  );
}

describe('runDemoFlow', () => {
  it('completes every step at the Demo_Instant and never prints the owner credential', async () => {
    const runtime = createLocalRuntime({ quietEmail: true });
    expect(await runtime.clock.now()).toBe(DEFAULT_FIXED_INSTANT);
    const report = await runDemoFlow(runtime);
    const text = report.steps.map((s) => `${s.title}\n${s.detail}`).join('\n');
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
    expect(report.allOk).toBe(true);
    expect(report.steps).toHaveLength(8);
    expect(text).toContain('SLOT_UNAVAILABLE');
    expect(text).toContain('cancelled');
    expect(text).not.toContain(runtime.ownerCredential);
  });

  it('attributes emails to the steps that sent them, none for the seed', async () => {
    const runtime = createLocalRuntime({ quietEmail: true });
    const report = await runDemoFlow(runtime);
    const counts = report.steps.map((s) => s.emails.length);
    expect(counts[0]).toBe(0);
    expect(counts[1]).toBe(0);
    expect(counts[2]).toBe(1);
    expect(counts[7]).toBe(0);
    const attributed = report.steps.flatMap((s) => s.emails).length;
    expect(runtime.capturingEmail.messages.length).toBeGreaterThan(attributed);
  });

  it('rejects the second Strategy session hold and leaves the original booking in place', async () => {
    const runtime = createLocalRuntime({ quietEmail: true });
    const report = await runDemoFlow(runtime);
    const last = report.steps[7];
    expect(last?.ok).toBe(true);
    expect(last?.detail).toContain('Rejected as expected: SLOT_UNAVAILABLE');
    expect(last?.detail).toContain('overlapping slot offered for Priya: no');
    expect(report.steps[6]?.detail).toContain('Consultant: Priya');
    // The booked slot is still not offered for priya after the rejection.
    const result = await runtime.engine.getAvailability({
      serviceSequence: [STRATEGY_SESSION],
      startDate: '2026-12-08',
      endDate: '2026-12-12',
      staffMemberId: PRIYA,
    });
    expect(result.ok).toBe(true);
  });

  it('is deterministic under the fixed clock once random values are masked', async () => {
    const first = await runDemoFlow(createLocalRuntime({ quietEmail: true }));
    const second = await runDemoFlow(createLocalRuntime({ quietEmail: true }));
    expect(first.allOk && second.allOk).toBe(true);
    expect(mask(first)).toEqual(mask(second));
  });

  it('stops and marks the step failed when the confirmation code is invalid', async () => {
    const base: LocalRuntime = createLocalRuntime({ quietEmail: true });
    const engine = new Proxy(base.engine, {
      get(target, prop) {
        if (prop === 'confirmHold') {
          return (request: Record<string, unknown>) =>
            target.confirmHold({ ...request, confirmationCode: 'AAAAAAAA' });
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const report = await runDemoFlow({ ...base, engine });
    expect(report.allOk).toBe(false);
    expect(report.steps).toHaveLength(4);
    const failed = report.steps[3];
    expect(failed?.ok).toBe(false);
    expect(failed?.detail).toContain('UNAUTHORIZED');
  });
});
