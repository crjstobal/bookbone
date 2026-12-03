import type { EmailMessage, EmailPort, EmailResult } from '../ports/email.js';

/**
 * Local email adapter. Writes the message to standard output as a single
 * entry. No network, no credentials. Never throws; a write failure yields
 * `{ delivered: false, reason }`.
 */
export class ConsoleEmailAdapter implements EmailPort {
  send(message: EmailMessage): Promise<EmailResult> {
    try {
      const entry =
        `[email] To: ${message.to}\n` +
        `[email] Subject: ${message.subject}\n` +
        `[email] Body:\n${message.body}\n`;
      process.stdout.write(entry);
      return Promise.resolve({ delivered: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return Promise.resolve({ delivered: false, reason });
    }
  }
}
