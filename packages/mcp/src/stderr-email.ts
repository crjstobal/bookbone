import { appendFile } from 'node:fs/promises';
import type { EmailMessage, EmailPort, EmailResult } from '@bookbone/core';
import { logFailure } from './logging.js';

export interface StderrEmailOptions {
  /** From BOOKBONE_MCP_OUTBOX_FILE only (filled in by runtime.ts). */
  readonly outboxFilePath?: string;
  /** Injected for tests; defaults to process.stderr. */
  readonly stderrStream?: NodeJS.WritableStream;
}

/** Streams that already carry our no-op 'error' listener (one per stream, not per instance). */
const guardedStreams = new WeakSet<NodeJS.WritableStream>();

type FailureKind = 'stderr_write_failed' | 'outbox_write_failed';

function formatMessage(message: EmailMessage): string {
  return `[bookbone-demo-email] to=${message.to} subject=${message.subject}\n${message.body}\n`;
}

/**
 * Demo email adapter for the stdio MCP server. Writes each message to
 * standard error (never standard output, which carries JSON-RPC) and,
 * when configured, appends it to an outbox file. Never throws; a failure
 * resolves `{ delivered: false, reason }` where the reason is the failure
 * kind only, never the message body.
 */
export class StderrEmail implements EmailPort {
  readonly #outboxFilePath: string | undefined;
  readonly #stream: NodeJS.WritableStream;

  constructor(options: StderrEmailOptions = {}) {
    this.#outboxFilePath =
      options.outboxFilePath !== undefined && options.outboxFilePath !== ''
        ? options.outboxFilePath
        : undefined;
    this.#stream = options.stderrStream ?? process.stderr;
    // A failed write also emits 'error'; without a listener that would crash the
    // process. The write callback already reports the failure, so swallow the event.
    if (typeof this.#stream.on === 'function' && !guardedStreams.has(this.#stream)) {
      guardedStreams.add(this.#stream);
      this.#stream.on('error', () => undefined);
    }
  }

  async send(message: EmailMessage): Promise<EmailResult> {
    const text = formatMessage(message);

    const streamOk = await this.#writeStream(text);
    if (!streamOk) return this.#fail('stderr_write_failed');

    if (this.#outboxFilePath !== undefined) {
      try {
        await appendFile(this.#outboxFilePath, text, 'utf8');
      } catch {
        return this.#fail('outbox_write_failed');
      }
    }
    return { delivered: true };
  }

  #writeStream(text: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      try {
        this.#stream.write(text, (error?: Error | null) => {
          resolve(error === undefined || error === null);
        });
      } catch {
        resolve(false);
      }
    });
  }

  #fail(kind: FailureKind): EmailResult {
    try {
      logFailure(kind);
    } catch {
      // Logging must never make send() throw.
    }
    return { delivered: false, reason: kind };
  }
}
