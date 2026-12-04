import type { EmailMessage, EmailPort, EmailResult } from '@bookbone/core';

/** A message the engine sent, plus its position in the send order. */
export interface CapturedMessage extends EmailMessage {
  /** Zero-based sequence index, so callers can find the latest message to an address. */
  readonly sentAt: number;
}

/**
 * Forwards every message unchanged to the wrapped email port and keeps a copy,
 * so the demo and tests can read the Confirmation_Code back out of the body.
 */
export class CapturingEmail implements EmailPort {
  readonly messages: CapturedMessage[] = [];

  private readonly inner: EmailPort;

  constructor(inner: EmailPort) {
    this.inner = inner;
  }

  async send(message: EmailMessage): Promise<EmailResult> {
    const result = await this.inner.send(message);
    this.messages.push({
      to: message.to,
      subject: message.subject,
      body: message.body,
      sentAt: this.messages.length,
    });
    return result;
  }
}

/** 8 characters from the engine's unambiguous uppercase alphabet (no 0/O, 1/I/L). */
const CODE_RE = /\b([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8})\b/;

/** Returns the Confirmation_Code found in the message body, or `undefined`. */
export function extractConfirmationCode(message: EmailMessage): string | undefined {
  return CODE_RE.exec(message.body)?.[1];
}
