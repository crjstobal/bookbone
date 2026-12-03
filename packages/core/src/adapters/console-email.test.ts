import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleEmailAdapter } from './console-email.js';

const message = {
  to: 'ada@example.com',
  subject: 'Your booking is confirmed',
  body: 'See you on Friday at 10:00.',
};

describe('ConsoleEmailAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes a single entry with recipient, subject and body (Req 18.2, 18.3)', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const result = await new ConsoleEmailAdapter().send(message);

    expect(result).toEqual({ delivered: true });
    expect(write).toHaveBeenCalledTimes(1);
    const entry = String(write.mock.calls[0]?.[0]);
    expect(entry).toContain(message.to);
    expect(entry).toContain(message.subject);
    expect(entry).toContain(message.body);
  });

  it('returns delivered: false without throwing when the write fails (Req 18.6)', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => {
      throw new Error('stdout closed');
    });

    const result = await new ConsoleEmailAdapter().send(message);

    expect(result).toEqual({ delivered: false, reason: 'stdout closed' });
  });
});
