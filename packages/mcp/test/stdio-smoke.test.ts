// Task 9.9: spawn the real CLI as a child process and talk JSON-RPC over stdio.
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers.js';

const TSX = resolve(REPO_ROOT, 'node_modules/.bin/tsx');
const SERVER = 'packages/mcp/bin/server.ts';
const CONFIG = 'examples/barbershop/src/bookbone.config.ts';
const SEED = 'examples/barbershop/src/seed.ts';
const TIMEOUT_MS = 90_000;

const PUBLIC_TOOLS = [
  'list_services',
  'get_availability',
  'create_booking',
  'confirm_booking',
  'cancel_booking',
  'reschedule_booking',
];
const OWNER_TOOLS = [
  'book_as_owner',
  'confirm_hold_as_owner',
  'cancel_as_owner',
  'reschedule_as_owner',
];

interface Child {
  readonly proc: ChildProcessWithoutNullStreams;
  readonly stdoutLines: string[];
  stderr: () => string;
  exit: Promise<number | null>;
  send(message: Record<string, unknown>): void;
  response(id: number): Promise<Record<string, unknown>>;
}

const children: ChildProcessWithoutNullStreams[] = [];

function start(args: string[]): Child {
  // Explicit minimal environment: no owner key, no outbox file, nothing from the developer's shell.
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
  const home = process.env['HOME'];
  if (home !== undefined) env['HOME'] = home;
  const proc = spawn(TSX, [SERVER, ...args], { cwd: REPO_ROOT, env, stdio: 'pipe' });
  children.push(proc);

  const stdoutLines: string[] = [];
  let stdoutBuffer = '';
  let stderrText = '';
  const waiters = new Set<() => void>();
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let index = stdoutBuffer.indexOf('\n');
    while (index >= 0) {
      const line = stdoutBuffer.slice(0, index);
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      if (line.trim() !== '') stdoutLines.push(line);
      index = stdoutBuffer.indexOf('\n');
    }
    for (const w of [...waiters]) w();
  });
  proc.stderr.on('data', (chunk: string) => {
    stderrText += chunk;
  });
  const exit = new Promise<number | null>((done) => {
    proc.on('close', (code) => done(code));
  });

  return {
    proc,
    stdoutLines,
    stderr: () => stderrText,
    exit,
    send: (message) => {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    },
    response: (id) =>
      new Promise((resolveResponse, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`no response for id ${id}; stderr: ${stderrText}`));
        }, TIMEOUT_MS - 10_000);
        const check = (): void => {
          for (const line of stdoutLines) {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            if (parsed['id'] === id) {
              clearTimeout(timer);
              waiters.delete(check);
              resolveResponse(parsed);
              return;
            }
          }
        };
        waiters.add(check);
        check();
      }),
  };
}

function toolText(response: Record<string, unknown>): Record<string, unknown> {
  const result = response['result'] as Record<string, unknown>;
  return result['structuredContent'] as Record<string, unknown>;
}

async function handshake(child: Child): Promise<void> {
  child.send({
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'stdio-smoke', version: '0.0.0' },
    },
  });
  const init = await child.response(1);
  expect(init['error']).toBeUndefined();
  child.send({ method: 'notifications/initialized' });
}

describe('stdio child process', () => {
  afterEach(() => {
    for (const proc of children.splice(0)) {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
  });

  it(
    'serves only protocol messages on stdout, lists public tools, and sends email to stderr',
    async () => {
      const child = start(['--config', CONFIG, '--seed', SEED]);
      await handshake(child);

      child.send({ id: 2, method: 'tools/list', params: {} });
      const list = await child.response(2);
      const tools = (list['result'] as { tools: { name: string }[] }).tools.map((t) => t.name);
      for (const name of PUBLIC_TOOLS) expect(tools).toContain(name);
      for (const name of OWNER_TOOLS) expect(tools).not.toContain(name);

      const callTool = async (
        id: number,
        name: string,
        args: Record<string, unknown>,
      ): Promise<Record<string, unknown>> => {
        child.send({ id, method: 'tools/call', params: { name, arguments: args } });
        return toolText(await child.response(id));
      };

      const availability = await callTool(3, 'get_availability', {
        serviceSequence: ['mens-cut'],
        startDate: '2026-12-09',
        endDate: '2026-12-09',
        limit: 5,
      });
      const slot = (availability['slots'] as { start: string; staffAssignments: string[] }[])[0];
      expect(slot).toBeDefined();

      const customerEmail = 'smoke.customer@example.com';
      const hold = await callTool(4, 'create_booking', {
        serviceSequence: ['mens-cut'],
        start: slot?.start,
        staffAssignments: slot?.staffAssignments,
        customer: { name: 'Smoke Customer', email: customerEmail },
        idempotencyKey: 'stdio-smoke-create-0001',
      });
      expect(hold['status']).toBe('held');

      // The email is written asynchronously to stderr; wait for it.
      const deadline = Date.now() + 20_000;
      while (!child.stderr().includes('[bookbone-demo-email]') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(child.stderr()).toContain('[bookbone-demo-email]');
      expect(child.stderr()).toContain(`to=${customerEmail}`);
      expect(child.stderr()).toMatch(/Your confirmation code is \S+?\. /);

      // Every stdout line is a JSON-RPC message, and the email never reaches stdout.
      expect(child.stdoutLines.length).toBeGreaterThan(0);
      for (const line of child.stdoutLines) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        expect(parsed['jsonrpc']).toBe('2.0');
      }
      const stdoutAll = child.stdoutLines.join('\n');
      expect(stdoutAll).not.toContain('[bookbone-demo-email]');
      expect(stdoutAll).not.toContain('Your confirmation code');

      // Ending stdin shuts the server down cleanly.
      child.proc.stdin.end();
      const code = await Promise.race([
        child.exit,
        new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 30_000)),
      ]);
      expect(code).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    'exits non-zero with a message on stderr when the config path is missing',
    async () => {
      const child = start(['--config', 'examples/barbershop/src/does-not-exist.ts']);
      const code = await Promise.race([
        child.exit,
        new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 60_000)),
      ]);
      expect(code).not.toBe(0);
      expect(code).not.toBe('timeout');
      expect(child.stderr().trim()).not.toBe('');
      expect(child.stdoutLines).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
