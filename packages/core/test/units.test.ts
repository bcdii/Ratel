import { describe, expect, it } from 'vitest';
import { diffContracts, extractExports } from '../src/contracts.js';
import { parsePatch } from '../src/diff.js';
import { createResolverContext, parseImports, resolveImport } from '../src/dependency.js';
import { computeImpact } from '../src/impact.js';
import { diffPackageJson } from '../src/manifest.js';
import type { DependencyGraph } from '../src/types.js';
import { tokenize } from '../src/util.js';

describe('parseImports', () => {
  it('finds static, re-export, dynamic and require specifiers', () => {
    const src = `
      import a from './a';
      import type { T } from "./types";
      export { b } from './b.js';
      export * from './c';
      const d = await import('./d');
      const e = require('e-pkg');
    `;
    expect(parseImports(src).sort()).toEqual(['./a', './b.js', './c', './d', './types', 'e-pkg']);
  });
});

describe('resolveImport', () => {
  it('resolves relative, index, .js→.ts, builtins and externals', async () => {
    const files = ['src/a.ts', 'src/lib/index.ts', 'src/util.ts', 'src/comp.tsx'];
    const ctx = await createResolverContext('/nonexistent', files);
    expect(resolveImport('src/a.ts', './lib', ctx)).toEqual({ kind: 'internal', path: 'src/lib/index.ts' });
    expect(resolveImport('src/a.ts', './util.js', ctx)).toEqual({ kind: 'internal', path: 'src/util.ts' });
    expect(resolveImport('src/lib/index.ts', '../comp', ctx)).toEqual({ kind: 'internal', path: 'src/comp.tsx' });
    expect(resolveImport('src/a.ts', 'node:fs', ctx)).toEqual({ kind: 'builtin', name: 'fs' });
    expect(resolveImport('src/a.ts', 'path', ctx)).toEqual({ kind: 'builtin', name: 'path' });
    expect(resolveImport('src/a.ts', '@scope/pkg/sub', ctx)).toEqual({ kind: 'external', packageName: '@scope/pkg' });
    expect(resolveImport('src/a.ts', './missing', ctx)).toEqual({ kind: 'unresolved' });
  });
});

describe('extractExports / diffContracts', () => {
  it('captures signatures, ignoring function bodies', () => {
    const before = `export function sum(a: number, b: number): number { return a + b; }`;
    const after = `export function sum(a: number, b: number): number { const r = a + b; return r; }`;
    expect(diffContracts('m.ts', before, after)).toEqual([]);
  });

  it('detects changed, removed and added exports', () => {
    const before = `
      export function sum(a: number, b: number): number { return a + b; }
      export const PI = 3.14;
      export interface User { id: string }
    `;
    const after = `
      export function sum(a: number, b: number, c?: number): number { return a + b; }
      export interface User { id: string; name: string }
      export type Id = string;
    `;
    const changes = diffContracts('m.ts', before, after);
    expect(changes.map((c) => `${c.change}:${c.symbol}`).sort()).toEqual(['added:Id', 'changed:User', 'changed:sum', 'removed:PI']);
  });

  it('marks appended optional parameters as backward compatible', () => {
    const before = `export function f(a: string): boolean { return true; }\nexport const g = (a: string) => a;`;
    const after = `export function f(a: string, min = 8): boolean { return true; }\nexport const g = (a: number) => a;`;
    const byName = Object.fromEntries(diffContracts('c.ts', before, after).map((c) => [c.symbol, c]));
    expect(byName.f?.compatible).toBe(true);
    expect(byName.g?.compatible).toBeUndefined();
  });

  it('ignores private class members but tracks public ones', () => {
    const a = `export class Svc { private x = 1; run(n: number): void {} }`;
    const b = `export class Svc { private y = 2; #z = 3; run(n: number): void {} }`;
    const c = `export class Svc { run(n: string): void {} }`;
    expect(diffContracts('s.ts', a, b)).toEqual([]);
    expect(diffContracts('s.ts', a, c)[0]?.change).toBe('changed');
  });

  it('handles arrow functions, re-exports, defaults and CommonJS', () => {
    const exp = extractExports(
      `
      export const add = (a: number, b = 2) => a + b;
      export { x as y } from './x';
      export * from './all';
      export default function main() {}
      `,
      'a.ts',
    );
    expect(exp.get('add')?.signature).toBe('(a: number, b?)');
    expect(exp.get('y')?.signature).toBe('x from ./x');
    expect(exp.has('* from ./all')).toBe(true);
    expect(exp.get('default')?.kind).toBe('function');

    const cjs = extractExports(`module.exports = { run, stop() {} }; exports.version = '1';`, 'c.js');
    expect([...cjs.keys()].sort()).toEqual(['run', 'stop', 'version']);
  });

  it('types exported constants by value, so a new value of the same type is not a contract change', () => {
    const sig = (src: string) => extractExports(src, 'c.ts').get('A')?.signature;
    expect(sig('export const A = 30;')).toBe(': number');
    expect(sig('export const A = 60 * 24 * 30;')).toBe(': number');
    expect(sig('export const A = -1;')).toBe(': number');
    expect(sig("export const A = 'x' + 1;")).toBe(': string');
    expect(sig('export const A = `v${1}`;')).toBe(': string');
    expect(sig('export const A = true;')).toBe(': boolean');
    expect(sig('export const A = [1, 2];')).toBe(': array');
    expect(sig('export const A = make();')).toBe(': unknown');
  });

  it('uses overload signatures as the contract', () => {
    const src = `
      export function f(a: string): string;
      export function f(a: number): number;
      export function f(a: any): any { return a; }
    `;
    expect(extractExports(src, 'o.ts').get('f')?.signature).toBe('(a: string): string | (a: number): number');
  });
});

describe('computeImpact', () => {
  it('walks reverse edges with distance and chain', () => {
    const graph: DependencyGraph = {
      nodes: ['a', 'b', 'c', 'd'],
      edges: [
        { from: 'b', to: 'a', specifier: './a' },
        { from: 'c', to: 'b', specifier: './b' },
        { from: 'd', to: 'c', specifier: './c' },
        { from: 'c', to: 'a', specifier: './a' },
      ],
      external: {},
      unresolved: [],
    };
    const r = computeImpact(graph, ['a']);
    expect(r.direct.map((f) => f.path)).toEqual(['b', 'c']);
    expect(r.transitive).toEqual([{ path: 'd', distance: 2, via: ['a', 'c', 'd'] }]);
    expect(computeImpact(graph, ['a'], 1).transitive).toEqual([]);
  });
});

describe('parsePatch', () => {
  it('tracks line numbers of added and removed lines', () => {
    const patch = ['@@ -1,3 +1,3 @@', ' keep', '-old', '+new', ' keep2', '@@ -10,1 +10,2 @@', ' x', '+y'].join('\n');
    const p = parsePatch(patch);
    expect(p.added).toEqual([
      { line: 2, text: 'new' },
      { line: 11, text: 'y' },
    ]);
    expect(p.removed).toEqual([{ line: 2, text: 'old' }]);
    expect(p.context).toEqual(['keep', 'keep2', 'x']);
  });
});

describe('diffPackageJson', () => {
  it('diffs dependency sections and scripts', () => {
    const before = JSON.stringify({ dependencies: { a: '1.0.0', b: '1.0.0' }, scripts: { test: 'vitest' } });
    const after = JSON.stringify({ dependencies: { a: '2.0.0', c: '1.0.0' }, scripts: { test: 'vitest', postinstall: 'node x.js' } });
    const changes = diffPackageJson('package.json', before, after);
    expect(changes.map((c) => `${c.section}.${c.name}:${c.change}`).sort()).toEqual([
      'dependencies.a:changed',
      'dependencies.b:removed',
      'dependencies.c:added',
      'scripts.postinstall:added',
    ]);
  });
});

describe('tokenize', () => {
  it('splits paths, camelCase and accents', () => {
    expect(tokenize('src/authService/getUserByID.ts')).toEqual(['src', 'auth', 'service', 'get', 'user', 'by', 'id', 'ts']);
    expect(tokenize('Validação de cadastro')).toEqual(['validacao', 'de', 'cadastro']);
  });
});
