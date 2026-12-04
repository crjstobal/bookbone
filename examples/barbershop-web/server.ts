// Demo web UI for the barbershop: a chat with a real Claude agent that books through the real
// Bookbone MCP server (in-process, over the MCP SDK's InMemoryTransport), next to a live board of
// the shop's day and the customer's inbox. Built with Claude Code for the demo video.
//
// Run from the repository root: ANTHROPIC_API_KEY=... npm run web:barbershop
// Then open http://localhost:4321
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { MemoryStorageAdapter, createEngine } from '@bookbone/core';
import type { Booking, EmailMessage, EmailPort, EmailResult, Hold } from '@bookbone/core';
import { loadConfigModule, loadSeedModule } from '../../packages/mcp/src/config-loader.js';
import { createBookboneServer } from '../../packages/mcp/src/mcp-binding.js';
import { FixedClock } from '../../packages/mcp/src/runtime.js';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env['PORT'] ?? 4321);
const MODEL = 'claude-opus-5-5';

/** Which example this page serves: BOOKBONE_EXAMPLE=barbershop (default) or restaurant. */
const PROFILES = {
  barbershop: {
    dir: 'barbershop',
    name: 'Barbería Sombra',
    tagline: 'Madrid · book by chatting with our agent',
    timeZone: 'Europe/Madrid',
    now: 'Today is Monday 2026-12-07 and it is 10:00 in Madrid.',
    kind: 'a barbershop in Madrid',
    day: '2026-12-09',
    startHour: 9,
    endHour: 20,
    inbox: 'ana@example.com',
    resource: 'barber',
    names: { marco: 'Marco', lucia: 'Lucía', diego: 'Diego' } as Record<string, string>,
    placeholder: "e.g. Book me a men's cut Wednesday at 10:00",
  },
  restaurant: {
    dir: 'restaurant',
    name: 'Nori Dining',
    tagline: 'Tokyo · reserve a table by chatting with our agent',
    timeZone: 'Asia/Tokyo',
    now: 'Today is Monday 2026-12-07 and it is 18:00 in Tokyo. The restaurant is closed on Mondays.',
    kind: 'a restaurant in Tokyo. Each staff member is a table; the services are party sizes',
    day: '2026-12-08',
    startHour: 11,
    endHour: 23,
    inbox: 'jordan@example.com',
    resource: 'table',
    names: Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`t${n}`, `Table ${n}`]),
    ) as Record<string, string>,
    placeholder: 'e.g. A table for 4 tomorrow at 19:00',
  },
};
const profile =
  PROFILES[(process.env['BOOKBONE_EXAMPLE'] ?? 'barbershop') as keyof typeof PROFILES] ??
  PROFILES.barbershop;

// ---------- live state pushed to the page ----------

interface BoardEntry {
  id: string;
  kind: 'hold' | 'booking';
  status: string;
  customer: string;
  blocks: { staff: string; start: string; end: string }[];
  seed: boolean;
}
interface InboxEmail {
  to: string;
  subject: string;
  body: string;
  at: number;
}

const board = new Map<string, BoardEntry>();
const inbox: InboxEmail[] = [];
const listeners = new Set<(event: string, data: unknown) => void>();
let seeding = true;

function broadcast(event: string, data: unknown): void {
  for (const l of listeners) l(event, data);
}

function toEntry(kind: 'hold' | 'booking', x: Hold | Booking): BoardEntry {
  return {
    id: x.id,
    kind,
    status: x.status,
    customer: x.customer.name,
    blocks: x.blocks.map((b) => ({ staff: b.staffMemberId, start: b.start, end: b.end })),
    seed: seeding,
  };
}

/** Memory storage that also reports every hold and booking write to the board. */
class ObservedStorage extends MemoryStorageAdapter {
  override putHold(hold: Hold): Promise<void> {
    const existing = board.get(hold.id);
    if (existing === undefined || existing.kind === 'hold') {
      board.set(hold.id, toEntry('hold', hold));
      broadcast('board', [...board.values()]);
    }
    return super.putHold(hold);
  }
  override putBooking(booking: Booking): Promise<void> {
    const prev = board.get(booking.id);
    const entry = toEntry('booking', booking);
    if (prev !== undefined) entry.seed = prev.seed;
    board.set(booking.id, entry);
    broadcast('board', [...board.values()]);
    return super.putBooking(booking);
  }
}

class InboxEmail_ implements EmailPort {
  send(message: EmailMessage): Promise<EmailResult> {
    if (!seeding) {
      const mail = { ...message, at: Date.now() };
      inbox.push(mail);
      broadcast('email', mail);
    }
    return Promise.resolve({ delivered: true });
  }
}

// ---------- engine + MCP server + MCP client ----------

const clock = new FixedClock();
const storage = new ObservedStorage({ clock });
const seedKey = randomBytes(16).toString('hex');
const engine = createEngine({ storage, clock, email: new InboxEmail_(), ownerCredential: seedKey });

const configPath = resolve(here, `../${profile.dir}/src/bookbone.config.ts`);
const seedPath = resolve(here, `../${profile.dir}/src/seed.ts`);
const loaded = await loadConfigModule(configPath);
if (!loaded.ok) throw new Error(loaded.error);
const cfg = await engine.loadConfig(loaded.value.engineConfig);
if (!cfg.ok) throw new Error(cfg.error.message);
const seed = await loadSeedModule(seedPath);
if (!seed.ok) throw new Error(seed.error);
const seeded = await seed.value(engine, seedKey);
if (!seeded.ok) throw new Error(seeded.error.message);
seeding = false;

const mcpServer = createBookboneServer(engine, loaded.value, '');
const mcp = new Client({ name: 'barberia-sombra-web', version: '0.1.0' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await mcpServer.connect(serverTransport);
await mcp.connect(clientTransport);

const mcpTools = (await mcp.listTools()).tools;
const tools: Anthropic.Tool[] = mcpTools.map((t) => ({
  name: t.name,
  description: t.description ?? '',
  input_schema: flattenSchema(t.inputSchema as Record<string, unknown>),
}));

/** The Messages API rejects oneOf/anyOf at the top level, so merge the branches' properties. */
function flattenSchema(schema: Record<string, unknown>): Anthropic.Tool.InputSchema {
  const branches = (schema['oneOf'] ?? schema['anyOf']) as Record<string, unknown>[] | undefined;
  if (branches === undefined) return schema as Anthropic.Tool.InputSchema;
  const properties: Record<string, unknown> = {
    ...((schema['properties'] as object | undefined) ?? {}),
  };
  for (const b of branches)
    Object.assign(properties, (b['properties'] as object | undefined) ?? {});
  return { type: 'object', properties };
}

// ---------- the agent ----------

const anthropic = new Anthropic();
const SYSTEM = `You are the booking assistant of ${profile.name}, ${profile.kind}.
You book only through the Bookbone tools. ${profile.now}
Times you show the customer are local time in ${profile.timeZone}.
When the customer names an exact day, time and barber, call create_booking directly: the engine checks the slot itself and refuses it if it is taken. Otherwise find a slot with get_availability first.
Use the customer's name and email; if the name is missing, use the part of the email before @.
Make up a fresh idempotencyKey for each new booking.
After create_booking, tell the customer the slot is held and that a confirmation code was emailed to them.
You can never confirm without that code. When they give you the code, call confirm_booking. After confirming, do not paste the management token; just say it was issued.
If a tool returns an error, explain it in one short, friendly sentence and offer the nearest alternative.
Keep every reply to two or three short sentences. No markdown headings, no tables.`;

const history: Anthropic.MessageParam[] = [];
let busy = false;

async function runAgent(userText: string): Promise<void> {
  history.push({ role: 'user', content: userText });
  for (let turn = 0; turn < 12; turn += 1) {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools,
      output_config: { effort: 'low' },
      messages: history,
    });
    history.push({ role: 'assistant', content: response.content });

    for (const block of response.content) {
      if (block.type === 'text' && block.text.trim() !== '') {
        broadcast('assistant', { text: block.text });
      }
    }
    if (response.stop_reason !== 'tool_use') return;

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      broadcast('tool', { name: block.name, input: block.input });
      const result = await mcp.callTool({
        name: block.name,
        arguments: block.input as Record<string, unknown>,
      });
      const isError = result['isError'] === true;
      const data = result['structuredContent'] ?? result['content'];
      const errorCode =
        isError && typeof data === 'object' && data !== null && 'code' in data
          ? String((data as { code: unknown }).code)
          : undefined;
      broadcast('toolResult', { name: block.name, isError, errorCode });
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: JSON.stringify(data),
        is_error: isError,
      });
    }
    history.push({ role: 'user', content: results });
  }
}

// ---------- HTTP ----------

const staff = loaded.value.engineConfig.staff.map((s) => ({
  id: s.id,
  name: profile.names[s.id] ?? s.id,
  hours: s.workingHours,
}));
const page = {
  name: profile.name,
  tagline: profile.tagline,
  timeZone: profile.timeZone,
  day: profile.day,
  startHour: profile.startHour,
  endHour: profile.endHour,
  inbox: profile.inbox,
  resource: profile.resource,
  placeholder: profile.placeholder,
};

createServer((req, res) => {
  void (async () => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(await readFile(resolve(here, 'index.html')));
      return;
    }
    if (req.method === 'GET' && req.url === '/logo.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end(await readFile(resolve(here, `../${profile.dir}/src/branding/logo.svg`)));
      return;
    }
    if (req.method === 'GET' && req.url === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      const send = (event: string, data: unknown): void => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      send('init', { page, staff, board: [...board.values()], inbox });
      listeners.add(send);
      req.on('close', () => listeners.delete(send));
      return;
    }
    if (req.method === 'POST' && req.url === '/chat') {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const { text } = JSON.parse(body) as { text: string };
      if (busy) {
        res.writeHead(409).end();
        return;
      }
      busy = true;
      res.writeHead(202).end();
      broadcast('busy', true);
      try {
        await runAgent(text);
      } catch (cause) {
        broadcast('assistant', {
          text: `Something went wrong on my side: ${cause instanceof Error ? cause.message : String(cause)}`,
        });
      } finally {
        busy = false;
        broadcast('busy', false);
      }
      return;
    }
    res.writeHead(404).end();
  })();
}).listen(PORT, () => {
  process.stderr.write(`${profile.name} demo on http://localhost:${PORT}\n`);
});
