import type { EmailMessage, EmailPort, EmailResult } from '@bookbone/core';
import { describe, expect, it } from 'vitest';
import { CapturingEmail, extractConfirmationCode } from '../src/capturing-email.js';

class StubEmail implements EmailPort {
  readonly received: EmailMessage[] = [];

  constructor(private readonly result: EmailResult) {}

  send(message: EmailMessage): Promise<EmailResult> {
    this.received.push(message);
    return Promise.resolve(this.result);
  }
}

const message: EmailMessage = {
  to: 'ana@example.com',
  subject: 'Your hold',
  body: 'Your confirmation code is K7M2QX9A. Keep it safe.',
};

describe('CapturingEmail', () => {
  it('forwards the message unchanged and returns the inner result', async () => {
    const inner = new StubEmail({ delivered: true });
    const result = await new CapturingEmail(inner).send(message);
    expect(result).toEqual({ delivered: true });
    expect(inner.received).toEqual([message]);
  });

  it('returns a failed inner result as is', async () => {
    const failed: EmailResult = { delivered: false, reason: 'boom' };
    const result = await new CapturingEmail(new StubEmail(failed)).send(message);
    expect(result).toEqual(failed);
  });

  it('records each message with a sequence index', async () => {
    const capturing = new CapturingEmail(new StubEmail({ delivered: true }));
    await capturing.send(message);
    await capturing.send({ ...message, to: 'bob@example.com' });
    expect(capturing.messages).toEqual([
      { ...message, sentAt: 0 },
      { ...message, to: 'bob@example.com', sentAt: 1 },
    ]);
  });
});

describe('extractConfirmationCode', () => {
  it('finds a code in a console-style body', () => {
    const body = '[email] Body:\nHello,\nCode: K7M2QX9A\nSee you soon.\n';
    expect(extractConfirmationCode({ ...message, body })).toBe('K7M2QX9A');
  });

  it('returns undefined when no code is present', () => {
    expect(extractConfirmationCode({ ...message, body: 'No code here.' })).toBeUndefined();
    expect(extractConfirmationCode({ ...message, body: 'too short ABC123' })).toBeUndefined();
  });
});
