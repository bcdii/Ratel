import { afterEach, describe, expect, it } from 'vitest';
import { buildDependencyGraph } from '../src/dependency.js';
import { analyze } from '../src/engine.js';
import { listProjectFiles } from '../src/scanner.js';
import { traceImpact } from '../src/symbols.js';
import type { AnalysisReport } from '../src/types.js';
import { createRepo, type Fixture } from './helpers.js';

let fx: Fixture | undefined;
afterEach(() => {
  fx?.cleanup();
  fx = undefined;
});

const CLIENT = 'export function createClient(url: string) {\n  return url;\n}\n';
const CLIENT_CHANGED = 'export function createClient(url: string, key: string) {\n  return url + key;\n}\n';

const affected = (r: AnalysisReport) => [...r.impact.direct, ...r.impact.transitive].map((f) => f.path).sort();
const node = (r: AnalysisReport, p: string) => r.graph!.nodes.find((n) => n.path === p);
const edge = (r: AnalysisReport, from: string, to: string) => r.graph!.edges.find((e) => e.from === from && e.to === to);

/** Commits `files`, applies `changes` (null deletes) and analyses the result. */
async function change(files: Record<string, string>, changes: Record<string, string | null>): Promise<AnalysisReport> {
  fx = createRepo(files);
  for (const [f, c] of Object.entries(changes)) {
    if (c === null) fx.remove(f);
    else fx.write(f, c);
  }
  return analyze({ root: fx.root });
}

describe('barrel files', () => {
  it.each([
    ['named', "export { createClient } from './client';\nexport { retry } from './retry';\n"],
    ['star', "export * from './client';\nexport * from './retry';\n"],
    ['import then export', "import { createClient } from './client';\nimport { retry } from './retry';\nexport { createClient, retry };\n"],
  ])('reaches only the importers of the changed symbol (%s)', async (_, barrel) => {
    const r = await change(
      {
        'http/client.ts': CLIENT,
        'http/retry.ts': 'export const retry = () => 1;\n',
        'http/index.ts': barrel,
        'a.ts': "import { createClient } from './http';\nexport const a = createClient('x');\n",
        'b.ts': "import { retry } from './http';\nexport const b = retry();\n",
        'uses-b.ts': "import { b } from './b';\nexport const c = b;\n",
      },
      { 'http/client.ts': CLIENT_CHANGED },
    );
    expect(affected(r)).toEqual(['a.ts', 'http/index.ts']);
    expect(node(r, 'a.ts')).toMatchObject({ state: 'attention', distance: 2, via: ['http/client.ts', 'http/index.ts', 'a.ts'] });
    expect(edge(r, 'a.ts', 'http/index.ts')).toMatchObject({
      relation: 'potential',
      affected: [{ symbol: 'createClient', change: 'changed', file: 'http/client.ts' }],
    });
  });

  it('follows chains of barrels and marks removed symbols as broken', async () => {
    const r = await change(
      {
        'lib/http/client.ts': CLIENT + 'export const TIMEOUT = 1;\n',
        'lib/http/index.ts': "export * from './client';\n",
        'lib/index.ts': "export * from './http';\nexport const VERSION = '1';\n",
        'a.ts': "import { createClient } from './lib';\nexport const a = createClient('x');\n",
        'version.ts': "import { VERSION } from './lib';\nexport const v = VERSION;\n",
        'timeout.ts': "import { TIMEOUT } from './lib';\nexport const t = TIMEOUT;\n",
      },
      { 'lib/http/client.ts': 'export const TIMEOUT = 2;\n' },
    );
    // timeout.ts uses a changed file, but its contract is intact.
    expect(affected(r)).toEqual(['a.ts', 'lib/http/index.ts', 'lib/index.ts', 'timeout.ts']);
    expect(node(r, 'a.ts')).toMatchObject({ state: 'broken', distance: 3 });
    expect(node(r, 'timeout.ts')).toMatchObject({ state: 'ok' });
  });

  it('follows renames along the chain', async () => {
    const r = await change(
      {
        'client.ts': 'export const foo = (n: number) => n;\nexport default function main() {}\n',
        'inner.ts': "export { foo as bar, default as run } from './client';\n",
        'index.ts': "export { bar as baz, run } from './inner';\n",
        'a.ts': "import { baz as local } from './index';\nexport const a = local(1);\n",
        'b.ts': "import { run } from './index';\nrun();\n",
      },
      { 'client.ts': 'export const foo = (n: string) => n;\nexport default function main() {}\n' },
    );
    expect(edge(r, 'a.ts', 'index.ts')).toMatchObject({
      relation: 'potential',
      affected: [{ symbol: 'baz', change: 'changed', file: 'client.ts', declaredAs: 'foo' }],
    });
    expect(node(r, 'b.ts')).toMatchObject({ state: 'ok' });
  });

  it('counts type-only imports and re-exports', async () => {
    const r = await change(
      {
        'types.ts': 'export interface User { id: string }\n',
        'other.ts': 'export type Other = 1;\n',
        'index.ts': "export type { User } from './types';\nexport type { Other } from './other';\n",
        'a.ts': "import type { User } from './index';\nexport const a = (u: User) => u.id;\n",
        'inline.ts': "import { type User } from './index';\nexport const i = (u: User) => u.id;\n",
        'b.ts': "import type { Other } from './index';\nexport const b: Other = 1;\n",
      },
      { 'types.ts': 'export interface User { id: number }\n' },
    );
    expect(affected(r)).toEqual(['a.ts', 'index.ts', 'inline.ts']);
    expect(node(r, 'a.ts')).toMatchObject({ state: 'attention' });
    expect(node(r, 'inline.ts')).toMatchObject({ state: 'attention' });
  });

  it('treats a workspace package entry as a barrel', async () => {
    const r = await change(
      {
        'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
        'packages/http/package.json': JSON.stringify({ name: '@acme/http', exports: { '.': { types: './src/main.ts', default: './src/main.ts' }, './retry': './src/internal/retry.ts', './x/*': './src/features/*.ts' } }),
        'packages/http/src/main.ts': "export * from './client';\nexport * from './internal/retry';\n",
        'packages/http/src/client.ts': CLIENT,
        'packages/http/src/internal/retry.ts': 'export const retry = 1;\n',
        'packages/http/src/features/log.ts': "export { createClient as log } from '../client';\n",
        'packages/app/package.json': JSON.stringify({ name: '@acme/app' }),
        'packages/app/a.ts': "import { createClient } from '@acme/http';\ncreateClient('x');\n",
        'packages/app/b.ts': "import { retry } from '@acme/http';\nimport { retry as r } from '@acme/http/retry';\nexport const b = retry + r;\n",
        'packages/app/c.ts': "import { log } from '@acme/http/x/log';\nlog('x');\n",
      },
      { 'packages/http/src/client.ts': CLIENT_CHANGED },
    );
    expect(affected(r)).toEqual(['packages/app/a.ts', 'packages/app/c.ts', 'packages/http/src/features/log.ts', 'packages/http/src/main.ts']);
    expect(node(r, 'packages/app/a.ts')).toMatchObject({ state: 'attention' });
    expect(node(r, 'packages/app/c.ts')).toMatchObject({ state: 'attention' });
  });

  it('stays conservative when the whole module is used', async () => {
    const r = await change(
      {
        'client.ts': CLIENT,
        'retry.ts': 'export const retry = 1;\n',
        'index.ts': "export * from './client';\nexport * from './retry';\n",
        'ns.ts': "import * as http from './index';\nexport const n = http.retry;\n",
        'cjs.js': "const http = require('./index');\nmodule.exports = http.retry;\n",
        'lazy.ts': "export const l = () => import('./index');\n",
        'side.ts': "import './index';\n",
        'pick.js': "const { retry } = require('./index');\nmodule.exports = retry;\n",
      },
      { 'client.ts': CLIENT_CHANGED },
    );
    expect(affected(r)).toEqual(['cjs.js', 'index.ts', 'lazy.ts', 'ns.ts', 'side.ts']);
    expect(node(r, 'ns.ts')).toMatchObject({ state: 'attention' });
  });

  it('reaches everything a barrel exposes when it also uses the changed file', async () => {
    const r = await change(
      {
        'client.ts': CLIENT,
        'index.ts': "import { createClient } from './client';\nexport { createClient };\nexport const shared = createClient('x');\n",
        'a.ts': "import { shared } from './index';\nexport const a = shared;\n",
      },
      { 'client.ts': CLIENT_CHANGED },
    );
    expect(affected(r)).toEqual(['a.ts', 'index.ts']);
  });

  it('does not report a symbol that moved behind the same barrel', async () => {
    const r = await change(
      {
        'client.ts': CLIENT + 'export const keep = 1;\n',
        'other.ts': 'export const o = 1;\n',
        'index.ts': "export * from './client';\nexport * from './other';\n",
        'a.ts': "import { createClient } from './index';\ncreateClient('x');\n",
      },
      { 'client.ts': 'export const keep = 1;\n', 'other.ts': 'export const o = 1;\n' + CLIENT },
    );
    expect(node(r, 'a.ts')).toMatchObject({ state: 'ok' });
  });

  it('marks importers as broken when the file behind the barrel is deleted', async () => {
    const r = await change(
      {
        'client.ts': CLIENT,
        'retry.ts': 'export const retry = 1;\n',
        'index.ts': "export * from './client';\nexport * from './retry';\n",
        'a.ts': "import { createClient } from './index';\ncreateClient('x');\n",
        'b.ts': "import { retry } from './index';\nexport const b = retry;\n",
      },
      { 'client.ts': null },
    );
    expect(affected(r)).toEqual(['a.ts', 'index.ts']);
    expect(node(r, 'a.ts')).toMatchObject({ state: 'broken' });
  });

  it('survives barrels that import each other', async () => {
    const r = await change(
      {
        'client.ts': CLIENT,
        'one.ts': "export * from './two';\nexport * from './client';\n",
        'two.ts': "export * from './one';\nexport const two = 2;\n",
        'a.ts': "import { createClient } from './two';\ncreateClient('x');\n",
        'b.ts': "import { two } from './one';\nexport const b = two;\n",
      },
      { 'client.ts': CLIENT_CHANGED },
    );
    expect(affected(r)).toEqual(['a.ts', 'one.ts', 'two.ts']);
    expect(node(r, 'a.ts')).toMatchObject({ state: 'attention' });
  });

  it('answers for a single file without a diff', async () => {
    fx = createRepo({
      'client.ts': CLIENT,
      'retry.ts': 'export const retry = 1;\n',
      'index.ts': "export * from './client';\nexport * as extra from './retry';\n",
      'a.ts': "import { createClient } from './index';\ncreateClient('x');\n",
      'b.ts': "import { extra } from './index';\nexport const b = extra.retry;\n",
    });
    const graph = await buildDependencyGraph(fx.root, await listProjectFiles(fx.root));
    const r = await traceImpact(fx.root, graph, ['retry.ts']);
    expect(r.direct.map((f) => f.path)).toEqual(['index.ts']);
    expect(r.transitive.map((f) => f.path)).toEqual(['b.ts']);
  });
});
