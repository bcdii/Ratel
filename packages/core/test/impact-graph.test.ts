import { afterEach, describe, expect, it } from 'vitest';
import { analyze } from '../src/engine.js';
import { extractImportBindings } from '../src/impact-graph.js';
import { createRepo, type Fixture } from './helpers.js';

let fx: Fixture | undefined;
afterEach(() => {
  fx?.cleanup();
  fx = undefined;
});

describe('extractImportBindings', () => {
  it('names what each specifier brings in', () => {
    const b = extractImportBindings(
      [
        "import def, { a, b as c } from './x';",
        "import * as ns from './y';",
        "import './side';",
        "export { d } from './z';",
        "export * from './w';",
        "const { e } = require('./r');",
        "const lazy = () => import('./lazy');",
        'export const v = a(c) + ns.run(def);',
      ].join('\n'),
      'f.ts',
    );
    expect(b.get('./x')).toMatchObject({ kind: 'import', symbols: ['default', 'a', 'b'] });
    expect(b.get('./y')).toMatchObject({ kind: 'import', symbols: ['*'] });
    expect(b.get('./side')).toMatchObject({ kind: 'side-effect', symbols: [] });
    expect(b.get('./z')).toMatchObject({ kind: 're-export', symbols: ['d'] });
    expect(b.get('./w')).toMatchObject({ kind: 're-export', symbols: ['*'] });
    expect(b.get('./r')).toMatchObject({ kind: 'require', symbols: ['e'] });
    expect(b.get('./lazy')).toMatchObject({ kind: 'dynamic', symbols: ['*'] });
    // evidence: where each import is and where its names are used
    expect(b.get('./x')).toMatchObject({ line: 1, uses: [{ symbol: 'a', line: 8 }, { symbol: 'b', line: 8 }, { symbol: 'default', line: 8 }] });
    expect(b.get('./y')?.uses).toEqual([{ symbol: 'run', line: 8, text: 'export const v = a(c) + ns.run(def);' }]);
  });
});

describe('impact graph', () => {
  it('links dependents by the symbols they use and flags breakage', async () => {
    fx = createRepo({
      'src/math.ts': 'export function sum(a: number, b: number) {\n  return a + b;\n}\nexport const PI = 3.14;\nexport const E = 2.71;\n',
      'src/util.ts': 'export const x = 1;\n',
      'src/calc.ts': "import { sum } from './math';\nimport { x } from './util';\nexport const double = (n: number) => sum(n, n) + x;\n",
      'src/circle.ts': "import { PI } from './math';\nexport const area = (r: number) => PI * r * r;\n",
      'src/euler.ts': "import { E } from './math';\nexport const e = E;\n",
      'src/app.ts': "import { double } from './calc';\nexport const v = double(2);\n",
    });
    // sum gains a required param (changed), PI removed, E untouched; math now imports util.
    fx.write('src/math.ts', "import { x } from './util';\nexport function sum(a: number, b: number, c: number) {\n  return a + b + c + x;\n}\nexport const E = 2.71;\n");
    const r = await analyze({ root: fx.root });
    const g = r.graph!;
    const node = (p: string) => g.nodes.find((n) => n.path === p);

    expect(node('src/math.ts')).toMatchObject({ role: 'changed', state: 'changed', status: 'modified' });
    expect(node('src/util.ts')).toMatchObject({ role: 'dependency', state: 'related' });
    expect(node('src/circle.ts')).toMatchObject({ role: 'dependent', state: 'broken', distance: 1 });
    expect(node('src/calc.ts')).toMatchObject({ role: 'dependent', state: 'attention', distance: 1 });
    expect(node('src/euler.ts')).toMatchObject({ role: 'dependent', state: 'ok' });
    expect(node('src/app.ts')).toMatchObject({ role: 'dependent', state: 'ok', distance: 2, via: ['src/math.ts', 'src/calc.ts', 'src/app.ts'] });

    const edge = (from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to);
    expect(edge('src/circle.ts', 'src/math.ts')).toMatchObject({
      symbols: ['PI'],
      relation: 'broken',
      line: 1,
      uses: [{ symbol: 'PI', line: 2 }],
      affected: [{ symbol: 'PI', change: 'removed' }],
    });
    expect(edge('src/calc.ts', 'src/math.ts')).toMatchObject({ symbols: ['sum'], relation: 'potential', affected: [{ symbol: 'sum', change: 'changed' }] });
    expect(edge('src/math.ts', 'src/util.ts')).toMatchObject({ relation: 'dependency' });
    expect(edge('src/euler.ts', 'src/math.ts')).toMatchObject({ relation: 'dependent' });
    expect(edge('src/euler.ts', 'src/math.ts')?.affected).toBeUndefined();
    expect(edge('src/app.ts', 'src/calc.ts')).toMatchObject({ symbols: ['double'] });
    expect(edge('src/math.ts', 'src/util.ts')).toMatchObject({ symbols: ['x'] });
    expect(r.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it('adds external packages and changed config files', async () => {
    fx = createRepo({
      'package.json': JSON.stringify({ name: 'p', dependencies: {} }),
      'src/a.ts': 'export const a = 1;\n',
    });
    fx.write('package.json', JSON.stringify({ name: 'p', dependencies: { axios: '^1.0.0' } }));
    fx.write('src/a.ts', "import axios from 'axios';\nexport const a = axios.get('/');\n");
    const g = (await analyze({ root: fx.root })).graph!;
    expect(g.nodes.find((n) => n.path === 'package.json')).toMatchObject({ role: 'changed', kind: 'config' });
    expect(g.nodes.find((n) => n.path === 'npm:axios')).toMatchObject({ role: 'dependency', kind: 'package', isNew: true });
    expect(g.edges.find((e) => e.from === 'src/a.ts' && e.to === 'npm:axios')).toMatchObject({ symbols: ['default'], line: 1, uses: [{ symbol: 'default', line: 2 }] });
    expect(g.edges.find((e) => e.from === 'package.json' && e.to === 'npm:axios')).toMatchObject({ kind: 'manifest' });
  });

  it('fingerprint changes with the diff and is stable otherwise', async () => {
    fx = createRepo({ 'a.ts': 'export const a = 1;\n' });
    fx.write('a.ts', 'export const a = 2;\n');
    const one = (await analyze({ root: fx.root })).fingerprint;
    expect((await analyze({ root: fx.root })).fingerprint).toBe(one);
    fx.write('a.ts', 'export const a = 3;\n');
    expect((await analyze({ root: fx.root })).fingerprint).not.toBe(one);
  });
});
