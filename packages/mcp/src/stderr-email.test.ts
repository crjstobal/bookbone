import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StderrEmail } from './stderr-email.js';

const message = {
  to: 'jane.doe@example.com',
  subject: 'Confirm your booking',
  body: 'Your code is CODE-987654. Tell the agent nothing else.',
};
const expectedText = `[bookbone-demo-email] to=${message.to} subject=${message.subject}\n${message.body}\n`;

function captureStream(): { stream: Writable; chunks: string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { stream, chunks };
}

function failingStream(): Writable {
  return new Writable({
    write(_chunk, _enc, cb) {
      cb(new Error(`boom ${message.body}`));
    },
  });
}

describe('StderrEmail', () => {
  let dir: string;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let processStderrLines: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bookbone-mcp-email-'));
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    processStderrLines = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      processStderrLines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the formatted message to the injected stream and nothing to stdout', async () => {
    const { stream, chunks } = captureStream();
    const email = new StderrEmail({ stderrStream: stream });

    const result = await email.send(message);

    expect(result).toEqual({ delivered: true });
    expect(chunks.join('')).toBe(expectedText);
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it('creates no file when no outbox path is set', async () => {
    const { stream } = captureStream();
    await new StderrEmail({ stderrStream: stream }).send(message);

    expect(await import('node:fs/promises').then((m) => m.readdir(dir))).toEqual([]);
  });

  it('appends messages to the outbox file in order', async () => {
    const outbox = join(dir, 'outbox.txt');
    const { stream } = captureStream();
    const email = new StderrEmail({ stderrStream: stream, outboxFilePath: outbox });
    const second = { ...message, subject: 'Second' };

    await email.send(message);
    await email.send(second);

    const contents = await readFile(outbox, 'utf8');
    const secondText = `[bookbone-demo-email] to=${message.to} subject=Second\n${message.body}\n`;
    expect(contents).toBe(expectedText + secondText);
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it('resolves delivered:false without the body when the stream fails', async () => {
    const outbox = join(dir, 'outbox.txt');
    const email = new StderrEmail({ stderrStream: failingStream(), outboxFilePath: outbox });

    const result = await email.send(message);

    expect(result.delivered).toBe(false);
    if (!result.delivered) {
      expect(result.reason).not.toContain(message.body);
      expect(result.reason).not.toContain('CODE-987654');
      expect(result.reason).not.toContain(message.to);
    }
    expect(existsSync(outbox)).toBe(false);
    expect(processStderrLines.join('')).not.toContain('CODE-987654');
    expect(stdoutSpy).not.toHaveBeenCalled();
  });

  it('resolves delivered:false without the body when appendFile fails', async () => {
    const { stream } = captureStream();
    const email = new StderrEmail({
      stderrStream: stream,
      outboxFilePath: join(dir, 'missing-dir', 'outbox.txt'),
    });

    const result = await email.send(message);

    expect(result.delivered).toBe(false);
    if (!result.delivered) {
      expect(result.reason).not.toContain(message.body);
      expect(result.reason).not.toContain('CODE-987654');
    }
    expect(processStderrLines.join('')).not.toContain('CODE-987654');
    expect(processStderrLines.join('')).not.toContain(message.to);
  });

  it('does not throw when the stream write throws synchronously', async () => {
    const throwing = {
      write() {
        throw new Error('sync boom');
      },
    } as unknown as NodeJS.WritableStream;

    await expect(new StderrEmail({ stderrStream: throwing }).send(message)).resolves.toMatchObject({
      delivered: false,
    });
  });
});
