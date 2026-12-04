import { describe, expect, it } from 'vitest';
import { DEFAULT_FIXED_INSTANT } from '../src/clocks.js';
import { runDemoFlow, type DemoReport } from '../src/demo-flow.js';
import { createLocalRuntime, type LocalRuntime } from '../src/runtime.js';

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
    expect(report.steps).toHaveLength(10);
    expect(text).toContain('cancelled');
    expect(text).toContain('Management_Token');
    expect(text).not.toContain(runtime.ownerCredential);
    const emailText = report.steps
      .flatMap((s) => s.emails)
      .map((m) => m.body)
      .join('\n');
    expect(emailText).not.toContain(runtime.ownerCredential);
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

  it('rejects the rival party with SLOT_UNAVAILABLE and keeps the slot taken', async () => {
    const report = await runDemoFlow(createLocalRuntime({ quietEmail: true }));
    const rival = report.steps[7];
    expect(rival?.ok).toBe(true);
    expect(rival?.detail).toContain('Rejected as expected: SLOT_UNAVAILABLE');
    expect(rival?.detail).toContain('slot offered for Table 5 (garden view, seats 4): no');
    expect(report.steps[5]?.detail).toContain('Released slot offered again');
    expect(report.steps[5]?.detail).toContain(': yes');
  });

  it('offers only the 4-tops t5 and t6 to a party of 2 at the full slot, and t1 to t4 at a free slot', async () => {
    const report = await runDemoFlow(createLocalRuntime({ quietEmail: true }));
    const full = report.steps[8];
    const free = report.steps[9];
    expect(full?.ok).toBe(true);
    expect(full?.detail).toContain('Tables offered: t5, t6');
    expect(free?.ok).toBe(true);
    const offered = /Tables offered: (.*)/.exec(free?.detail ?? '')?.[1]?.split(', ') ?? [];
    for (const id of ['t1', 't2', 't3', 't4']) expect(offered).toContain(id);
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
    expect(report.steps[3]?.ok).toBe(false);
    expect(report.steps[3]?.detail).toContain('UNAUTHORIZED');
  });
});
