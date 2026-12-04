import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logFailure, logStartup, logToolCall } from './logging.js';

describe('logging', () => {
  let stderrLines: string[];
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stderrLines = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stderrLines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logToolCall writes one JSON line with exactly tool, outcome and durationMs', () => {
    logToolCall({ tool: 'create_booking', outcome: 'ok', durationMs: 12 });

    expect(stderrLines).toHaveLength(1);
    const line = stderrLines[0] ?? '';
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd().includes('\n')).toBe(false);
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['durationMs', 'outcome', 'tool']);
    expect(parsed).toEqual({ tool: 'create_booking', outcome: 'ok', durationMs: 12 });
  });

  it('logToolCall drops extra fields smuggled in by a caller', () => {
    const entry = {
      tool: 'confirm_booking',
      outcome: 'UNAUTHORIZED',
      durationMs: 3,
      confirmationCode: 'CODE-123456',
      managementToken: 'tok_secret',
      ownerKey: 'owner-key-secret',
      email: 'jane.doe@example.com',
    };
    logToolCall(entry as Parameters<typeof logToolCall>[0]);

    const line = stderrLines.join('');
    for (const secret of [
      'CODE-123456',
      'tok_secret',
      'owner-key-secret',
      'jane.doe@example.com',
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(Object.keys(JSON.parse(line) as object).sort()).toEqual([
      'durationMs',
      'outcome',
      'tool',
    ]);
  });

  it('logStartup and logFailure write one JSON line each to stderr', () => {
    logStartup('Owner tools are disabled');
    logFailure('stderr_write_failed');

    expect(stderrLines).toHaveLength(2);
    expect(JSON.parse(stderrLines[0] ?? '')).toEqual({
      event: 'startup',
      message: 'Owner tools are disabled',
    });
    expect(JSON.parse(stderrLines[1] ?? '')).toEqual({
      event: 'failure',
      kind: 'stderr_write_failed',
    });
  });

  it('never writes to standard output', () => {
    logToolCall({ tool: 'list_services', outcome: 'ok', durationMs: 1 });
    logStartup('hello');
    logFailure('outbox_write_failed');

    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it('does not throw when stderr write fails', () => {
    vi.mocked(process.stderr.write).mockImplementation(() => {
      throw new Error('EPIPE');
    });

    expect(() =>
      logToolCall({ tool: 'list_services', outcome: 'ok', durationMs: 1 }),
    ).not.toThrow();
    expect(() => logFailure('x')).not.toThrow();
  });
});
