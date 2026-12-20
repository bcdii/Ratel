import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { watchTree, type TreeWatcher } from '../src/watch.js';
import { createRepo, type Fixture } from './helpers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (check()) return true;
  return check();
}

let fx: Fixture | undefined;
let watcher: TreeWatcher | undefined;
afterEach(() => {
  watcher?.close();
  fx?.cleanup();
  watcher = fx = undefined;
});

describe.each(['recursive', 'per-folder'] as const)('watchTree (%s)', (strategy) => {
  it('reports project files, including in new folders, and skips ignored folders', async () => {
    fx = createRepo({ 'src/a.ts': 'export const a = 1;\n', 'node_modules/dep/index.js': 'module.exports = 1;\n' });
    const seen = new Set<string>();
    watcher = watchTree(fx.root, { strategy, onChange: (rel) => seen.add(rel) });
    await sleep(300); // let the watchers settle

    writeFileSync(path.join(fx.root, 'node_modules/dep/index.js'), 'module.exports = 2;\n');
    writeFileSync(path.join(fx.root, 'src/a.ts'), 'export const a = 2;\n');
    expect(await until(() => seen.has('src/a.ts'))).toBe(true);

    mkdirSync(path.join(fx.root, 'src/feature'));
    await sleep(300); // a new folder is picked up asynchronously
    writeFileSync(path.join(fx.root, 'src/feature/b.ts'), 'export const b = 1;\n');
    expect(await until(() => seen.has('src/feature/b.ts'))).toBe(true);

    expect([...seen].filter((p) => p.startsWith('node_modules') || p.startsWith('.git/'))).toEqual([]);
  });
});

describe('watchTree limits', () => {
  it('stops adding folders past maxDirs and says so once', async () => {
    fx = createRepo({ 'a/1.ts': '', 'b/1.ts': '', 'c/1.ts': '', 'd/1.ts': '' });
    const errors: unknown[] = [];
    watcher = watchTree(fx.root, { strategy: 'per-folder', maxDirs: 2, onChange: () => undefined, onError: (e) => errors.push(e) });
    expect(await until(() => errors.length > 0)).toBe(true);
    await sleep(200);
    expect(errors).toHaveLength(1);
  });
});
