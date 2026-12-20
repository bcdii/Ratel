import { afterEach, describe, expect, it } from 'vitest';
import { buildArchitecture } from '../src/architecture.js';
import { layerOf } from '../src/layers.js';
import { createRepo, type Fixture } from './helpers.js';

let repo: Fixture | undefined;
afterEach(() => repo?.cleanup());

describe('layerOf', () => {
  it('infers the layer from the path', () => {
    expect(layerOf('src/components/Button.tsx')).toBe('ui');
    expect(layerOf('src/hooks/useCart.ts')).toBe('module');
    expect(layerOf('src/api/routes.ts')).toBe('server');
    expect(layerOf('src/models/user.ts')).toBe('data');
    expect(layerOf('src/cart.test.ts')).toBe('test');
    expect(layerOf('tsconfig.json')).toBe('config');
    expect(layerOf('npm:react')).toBe('package');
    expect(layerOf('scripts/build.ts')).toBe('code');
  });
});

describe('buildArchitecture', () => {
  it('groups files by folder and layer and counts imports between groups', async () => {
    repo = createRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' } }),
      'package-lock.json': '{}',
      'src/pages/Home.tsx': "import React from 'react';\nimport { getUser } from '../services/user.js';\nimport { useCart } from '../hooks/useCart.js';\nexport const Home = () => [getUser(), useCart()];\n",
      'src/pages/About.tsx': "import { getUser } from '../services/user.js';\nexport const About = () => getUser();\n",
      'src/hooks/useCart.ts': 'export const useCart = () => 1;\n',
      'src/services/user.ts': "export const getUser = () => 'u';\n",
      'test/user.test.ts': "import { getUser } from '../src/services/user.js';\ngetUser();\n",
    });
    const arch = await buildArchitecture({ root: repo.root });

    const ids = arch.modules.map((m) => m.id);
    expect(ids).toEqual(['ui:src/pages', 'module:src/hooks', 'data:src/services', 'config:.', 'test:test']);
    expect(arch.modules.find((m) => m.id === 'config:.')!.files).toEqual(['package.json']); // lockfiles left out
    expect(arch.links).toContainEqual({ from: 'ui:src/pages', to: 'data:src/services', imports: 2 });
    expect(arch.links).toContainEqual({ from: 'ui:src/pages', to: 'module:src/hooks', imports: 1 });
    expect(arch.links).toContainEqual({ from: 'test:test', to: 'data:src/services', imports: 1 });
    expect(arch.packages).toEqual([{ name: 'react', modules: ['ui:src/pages'] }]);
  });

  it('merges deep folders into their parents when there are too many modules', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`src/features/f${i}/index.ts`] = `export const v${i} = ${i};\n`;
    repo = createRepo(files);
    const arch = await buildArchitecture({ root: repo.root, maxModules: 3 });
    expect(arch.modules.map((m) => m.id)).toEqual(['code:src/features']);
    expect(arch.collapsed).toBe(6);
  });
});
