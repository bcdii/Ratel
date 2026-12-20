import path from 'node:path';
import { buildDependencyGraph, type ImportCache } from './dependency.js';
import { LAYER_ORDER, layerOf, type Layer } from './layers.js';
import { isIgnoredPath, listProjectFiles, resolveProjectRoot } from './scanner.js';
import { isSourceFile } from './util.js';

/** A folder of files that share a layer: the unit of the architecture view. */
export interface ArchitectureModule {
  /** `<layer>:<folder>`, stable across runs. */
  id: string;
  layer: Layer;
  /** Folder relative to the project root, posix; "." for the root. */
  dir: string;
  files: string[];
}

export interface ArchitectureLink {
  from: string;
  to: string;
  /** Number of file-to-file imports between the two modules. */
  imports: number;
}

export interface ArchitecturePackage {
  name: string;
  /** Modules that import it. */
  modules: string[];
}

export interface Architecture {
  generatedAt: string;
  modules: ArchitectureModule[];
  links: ArchitectureLink[];
  /** Most used external packages. */
  packages: ArchitecturePackage[];
  /** Folders merged into their parents to keep the view readable. */
  collapsed: number;
}

export interface ArchitectureOptions {
  root: string;
  cache?: ImportCache;
  /** Upper bound on modules before deep folders are merged into their parents. Default 56. */
  maxModules?: number;
  /** Packages listed. Default 18. */
  maxPackages?: number;
}

const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.ya?ml|bun\.lockb?)$/;

const depth = (dir: string) => (dir === '.' ? 0 : dir.split('/').length);
const parentDir = (dir: string) => {
  const p = path.posix.dirname(dir);
  return p === dir ? '.' : p;
};

/**
 * The project seen from above: files grouped by folder and layer, with the imports
 * between those groups. Layers are inferred from paths (see layers.ts).
 */
export async function buildArchitecture(options: ArchitectureOptions): Promise<Architecture> {
  const root = await resolveProjectRoot(options.root);
  const maxModules = options.maxModules ?? 56;
  const all = (await listProjectFiles(root)).filter((f) => !isIgnoredPath(f) && !LOCKFILE.test(f));
  const files = all.filter((f) => isSourceFile(f) || layerOf(f) === 'config');
  const graph = await buildDependencyGraph(root, all, options.cache ? { cache: options.cache } : {});

  // file -> [layer, folder]; folders shrink below until the module count fits.
  const placed = new Map<string, { layer: Layer; dir: string }>();
  for (const f of files) placed.set(f, { layer: layerOf(f), dir: path.posix.dirname(f) });

  const keyOf = (p: { layer: Layer; dir: string }) => `${p.layer}:${p.dir}`;
  const countModules = () => new Set([...placed.values()].map(keyOf)).size;

  let collapsed = 0;
  while (countModules() > maxModules) {
    const deepest = Math.max(...[...placed.values()].map((p) => depth(p.dir)));
    if (deepest === 0) break;
    const merged = new Set<string>();
    for (const p of placed.values())
      if (depth(p.dir) === deepest) {
        merged.add(p.dir);
        p.dir = parentDir(p.dir);
      }
    collapsed += merged.size;
  }

  const modules = new Map<string, ArchitectureModule>();
  const moduleOf = new Map<string, string>();
  for (const [file, p] of placed) {
    const id = keyOf(p);
    const m = modules.get(id) ?? { id, layer: p.layer, dir: p.dir, files: [] };
    m.files.push(file);
    modules.set(id, m);
    moduleOf.set(file, id);
  }

  const linkCount = new Map<string, number>();
  for (const e of graph.edges) {
    const from = moduleOf.get(e.from);
    const to = moduleOf.get(e.to);
    if (!from || !to || from === to) continue;
    const k = `${from}\n${to}`;
    linkCount.set(k, (linkCount.get(k) ?? 0) + 1);
  }
  const links = [...linkCount].map(([k, imports]) => {
    const [from, to] = k.split('\n') as [string, string];
    return { from, to, imports };
  });

  const usedBy = new Map<string, Set<string>>();
  for (const [file, names] of Object.entries(graph.external)) {
    const m = moduleOf.get(file);
    if (!m) continue;
    for (const n of names) {
      const set = usedBy.get(n) ?? new Set<string>();
      set.add(m);
      usedBy.set(n, set);
    }
  }
  const packages = [...usedBy]
    .map(([name, set]) => ({ name, modules: [...set].sort() }))
    .sort((a, b) => b.modules.length - a.modules.length || a.name.localeCompare(b.name))
    .slice(0, options.maxPackages ?? 18);

  const order = (l: Layer) => LAYER_ORDER.indexOf(l);
  return {
    generatedAt: new Date().toISOString(),
    modules: [...modules.values()]
      .map((m) => ({ ...m, files: m.files.sort() }))
      .sort((a, b) => order(a.layer) - order(b.layer) || b.files.length - a.files.length || a.dir.localeCompare(b.dir)),
    links,
    packages,
    collapsed,
  };
}
