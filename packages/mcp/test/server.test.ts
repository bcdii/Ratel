import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '@ratel-dev/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createRepo, type Fixture } from '../../core/test/helpers.js';
import { createRatelServer, type RatelServer } from '../src/server.js';

const FILES = {
  'package.json': JSON.stringify({ name: 'shop' }),
  'src/auth/validate.ts': 'export function validatePassword(pw: string): boolean {\n  return pw.length >= 6;\n}\n',
  'src/auth/signup.ts': "import { validatePassword } from './validate.js';\nexport const signup = (pw: string) => validatePassword(pw);\n",
  'src/billing/price.ts': 'export function price(cents: number, currency: string): string {\n  return `${currency} ${cents / 100}`;\n}\n',
  'src/ui/cart.ts': "import { price } from '../billing/price.js';\nexport const total = (c: number) => price(c, 'BRL');\n",
};

type TextResult = { content: { type: string; text: string }[]; isError?: boolean };
const textOf = (r: unknown) => (r as TextResult).content.map((c) => c.text).join('\n');

let fx: Fixture | undefined;
let ratel: RatelServer | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close();
  await ratel?.close();
  fx?.cleanup();
  fx = ratel = client = undefined;
});

async function connect(root: string): Promise<Client> {
  ratel = createRatelServer({ root, debounceMs: 50 });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await ratel.server.connect(serverT);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(clientT);
  return client;
}

describe('ratel MCP server', () => {
  it('lists its tools and workflow instructions', async () => {
    fx = createRepo(FILES);
    const c = await connect(fx.root);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'ratel_analyze',
      'ratel_check_impact',
      'ratel_end_session',
      'ratel_record_event',
      'ratel_start_session',
    ]);
    expect(c.getInstructions()).toContain('ratel_start_session');
  });

  it('runs a full agent session: intent → check → edit → analyse → end', async () => {
    fx = createRepo(FILES);
    fx.write('notes.txt', 'dirty before the agent started\n');
    const c = await connect(fx.root);

    const start = textOf(await c.callTool({ name: 'ratel_start_session', arguments: { intent: 'Exigir senha com no mínimo 8 caracteres no cadastro', agent: 'test-agent' } }));
    expect(start).toMatch(/Session \S+ started/);
    expect(start).toContain('notes.txt'); // pre-existing change is surfaced

    const check = textOf(await c.callTool({ name: 'ratel_check_impact', arguments: { files: ['src/billing/price.ts', 'nope.ts'] } }));
    expect(check).toContain('direct dependents (1): src/ui/cart.ts');
    expect(check).toContain('function price (cents: number, currency: string): string');
    expect(check).toContain('nope.ts: not found');

    // the "agent" edits: one in scope, one out of scope that breaks a contract
    fx.write('src/auth/validate.ts', 'export function validatePassword(pw: string): boolean {\n  return pw.length >= 8;\n}\n');
    fx.write('src/billing/price.ts', 'export function price(cents: number): string {\n  return `R$ ${cents / 100}`;\n}\n');

    const analysis = textOf(await c.callTool({ name: 'ratel_analyze', arguments: {} }));
    expect(analysis).toContain('src/auth/validate.ts (+1 −1) [in-scope]');
    expect(analysis).toContain('src/billing/price.ts (+2 −2) [unrelated]');
    expect(analysis).toContain('[HIGH] Signature changed: price');
    expect(analysis).toContain('Possibly out of scope: src/billing/price.ts');
    expect(analysis).toContain('src/ui/cart.ts');

    const rec = await c.callTool({ name: 'ratel_record_event', arguments: { kind: 'decision', message: 'changed price by mistake' } });
    expect((rec as TextResult).isError).toBeFalsy();

    const end = textOf(await c.callTool({ name: 'ratel_end_session', arguments: { format: 'markdown' } }));
    expect(end).toContain('# Ratel report — shop');
  });

  it('persists the session with intent and agent events', async () => {
    fx = createRepo(FILES);
    const c = await connect(fx.root);
    await c.callTool({ name: 'ratel_start_session', arguments: { intent: 'tarefa X', goals: ['a'], agent: 'claude-code' } });
    await c.callTool({ name: 'ratel_record_event', arguments: { kind: 'note', message: 'hello', files: ['src/ui/cart.ts'] } });
    await c.callTool({ name: 'ratel_end_session', arguments: {} });

    const { resolveProjectRoot } = await import('@ratel-dev/core');
    const sessions = await new SessionStore(await resolveProjectRoot(fx.root)).list();
    expect(sessions).toHaveLength(1);
    const s = sessions[0]!;
    expect(s.intent).toEqual({ request: 'tarefa X', goals: ['a'], source: 'mcp:claude-code' });
    expect(s.endedAt).toBeDefined();
    expect(s.events.find((e) => e.type === 'agent.event')?.data).toEqual({ kind: 'note', message: 'hello', files: ['src/ui/cart.ts'] });
  });

  it('returns tool errors instead of throwing', async () => {
    fx = createRepo(FILES);
    const c = await connect(fx.root);
    const r = (await c.callTool({ name: 'ratel_record_event', arguments: { kind: 'x', message: 'y' } })) as TextResult;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('No active session');
    // analyze works without a session (compares against HEAD)
    expect(textOf(await c.callTool({ name: 'ratel_analyze', arguments: {} }))).toContain('No changes');
  });
});

describe('ratel-mcp over stdio', () => {
  it('starts the built binary and answers tool calls', async () => {
    fx = createRepo(FILES);
    fx.write('src/billing/price.ts', 'export function price(cents: number): string {\n  return String(cents);\n}\n');
    const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js');
    const transport = new StdioClientTransport({ command: process.execPath, args: [bin, '--root', fx.root], stderr: 'pipe' });
    client = new Client({ name: 'stdio-test', version: '0' });
    await client.connect(transport);
    const out = textOf(await client.callTool({ name: 'ratel_analyze', arguments: {} }));
    expect(out).toContain('Signature changed: price');
  });
});
