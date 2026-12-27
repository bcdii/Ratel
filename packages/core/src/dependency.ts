import { promises as fs } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import type { DependencyEdge, DependencyGraph, ImportResolution, UnresolvedImport } from './types.js';
import { isSourceFile, unique } from './util.js';

const posix = path.posix;

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json'];

const JS_TO_TS: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

const BUILTINS = new Set(builtinModules);

interface PathAlias {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  targets: string[];
}

interface WorkspacePackage {
  name: string;
  dir: string;
  entries: string[];
  /** `exports` field: subpath ('.', './client', './features/*') -> files, relative to the root. */
  exports: Map<string, string[]>;
}

export interface ResolverContext {
  files: Set<string>;
  aliases: PathAlias[];
  baseUrl?: string;
  workspacePackages: WorkspacePackage[];
}

/** Extracts module specifiers (imports, re-exports, require, dynamic import) from source text. */
export function parseImports(content: string): string[] {
  const info = ts.preProcessFile(content, true, true);
  const specifiers = info.importedFiles.map((f) => f.fileName);
  // preProcessFile misses `export * as ns from`.
  if (/\bexport\s+(type\s+)?\*\s*as\b/.test(content)) {
    for (const st of ts.createSourceFile('module.tsx', content, ts.ScriptTarget.Latest).statements) {
      if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) specifiers.push(st.moduleSpecifier.text);
    }
  }
  return unique(specifiers);
}

function firstExisting(candidates: string[], files: Set<string>): string | undefined {
  return candidates.find((c) => files.has(c));
}

function fileCandidates(base: string): string[] {
  const cands = [base];
  const ext = posix.extname(base);
  const mapped = JS_TO_TS[ext];
  if (mapped) for (const m of mapped) cands.push(base.slice(0, -ext.length) + m);
  for (const e of RESOLVE_EXTENSIONS) cands.push(base + e);
  for (const e of RESOLVE_EXTENSIONS) cands.push(`${base}/index${e}`);
  return cands;
}

function resolvePath(base: string, files: Set<string>): string | undefined {
  const normalized = posix.normalize(base).replace(/^\.\//, '').replace(/\/$/, '');
  if (normalized.startsWith('../') || normalized === '..') return undefined;
  return firstExisting(fileCandidates(normalized), files);
}

export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

export function resolveImport(fromFile: string, specifier: string, ctx: ResolverContext): ImportResolution {
  if (specifier.startsWith('node:') || BUILTINS.has(specifier) || BUILTINS.has(specifier.split('/')[0]!)) {
    return { kind: 'builtin', name: specifier.replace(/^node:/, '') };
  }

  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const base = specifier.startsWith('/') ? specifier.slice(1) : posix.join(posix.dirname(fromFile), specifier);
    const hit = resolvePath(base, ctx.files);
    return hit ? { kind: 'internal', path: hit } : { kind: 'unresolved' };
  }

  for (const alias of ctx.aliases) {
    let captured: string | undefined;
    if (alias.wildcard) {
      if (specifier.startsWith(alias.prefix) && specifier.endsWith(alias.suffix)) {
        captured = specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
      }
    } else if (specifier === alias.prefix) {
      captured = '';
    }
    if (captured === undefined) continue;
    for (const target of alias.targets) {
      const hit = resolvePath(target.replace('*', captured), ctx.files);
      if (hit) return { kind: 'internal', path: hit };
    }
  }

  const pkgName = packageNameOf(specifier);
  const ws = ctx.workspacePackages.find((p) => p.name === pkgName);
  if (ws) {
    const sub = specifier.slice(pkgName.length).replace(/^\//, '');
    const bases = [...exportTargets(ws, sub), ...(sub ? [posix.join(ws.dir, sub), posix.join(ws.dir, 'src', sub)] : ws.entries)];
    for (const b of bases) {
      const hit = resolvePath(b, ctx.files);
      if (hit) return { kind: 'internal', path: hit };
    }
  }

  if (ctx.baseUrl !== undefined) {
    const hit = resolvePath(posix.join(ctx.baseUrl, specifier), ctx.files);
    if (hit) return { kind: 'internal', path: hit };
  }

  return { kind: 'external', packageName: pkgName };
}

/** Every file named by an `exports` entry, whatever the condition (`types`, `import`, `default`, ...). */
function exportFiles(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(exportFiles);
  return [];
}

function parsePackageExports(dir: string, value: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!value) return out;
  const isSubpaths = typeof value === 'object' && Object.keys(value).some((k) => k.startsWith('.'));
  for (const [subpath, target] of isSubpaths ? Object.entries(value) : [['.', value] as const]) {
    out.set(subpath, exportFiles(target).map((f) => posix.join(dir, f)));
  }
  return out;
}

function exportTargets(ws: WorkspacePackage, sub: string): string[] {
  const subpath = sub ? `./${sub}` : '.';
  const exact = ws.exports.get(subpath);
  if (exact) return exact;
  for (const [pattern, targets] of ws.exports) {
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (subpath.length < prefix.length + suffix.length || !subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const captured = subpath.slice(prefix.length, subpath.length - suffix.length);
    return targets.map((t) => t.replaceAll('*', () => captured));
  }
  return [];
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await fs.readFile(file, 'utf8');
    const parsed = ts.parseConfigFileTextToJson(file, text);
    return parsed.config as Record<string, unknown> | undefined;
  } catch {
    return undefined;
  }
}

/** Builds resolution context from the root tsconfig/jsconfig and workspace package.json files. */
export async function createResolverContext(root: string, files: string[], extraKnownFiles: string[] = []): Promise<ResolverContext> {
  const fileSet = new Set([...files, ...extraKnownFiles]);
  const ctx: ResolverContext = { files: fileSet, aliases: [], workspacePackages: [] };

  const configName = files.includes('tsconfig.json') ? 'tsconfig.json' : files.includes('jsconfig.json') ? 'jsconfig.json' : undefined;
  if (configName) {
    const config = await readJson(path.join(root, configName));
    const options = (config?.compilerOptions ?? {}) as { baseUrl?: string; paths?: Record<string, string[]> };
    const baseUrl = options.baseUrl !== undefined ? posix.normalize(options.baseUrl).replace(/^\.\/?/, '') : undefined;
    if (baseUrl !== undefined) ctx.baseUrl = baseUrl;
    const pathsBase = baseUrl ?? '';
    for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
      const star = pattern.indexOf('*');
      ctx.aliases.push({
        prefix: star >= 0 ? pattern.slice(0, star) : pattern,
        suffix: star >= 0 ? pattern.slice(star + 1) : '',
        wildcard: star >= 0,
        targets: targets.map((t) => posix.join(pathsBase, t)),
      });
    }
  }

  for (const manifest of files.filter((f) => f.endsWith('package.json') && f !== 'package.json')) {
    const pkg = await readJson(path.join(root, manifest));
    if (!pkg || typeof pkg.name !== 'string') continue;
    const dir = posix.dirname(manifest);
    const entries: string[] = [];
    for (const field of ['source', 'types', 'module', 'main']) {
      const value = pkg[field];
      if (typeof value === 'string') entries.push(posix.join(dir, value));
    }
    entries.push(posix.join(dir, 'src/index'), posix.join(dir, 'index'));
    ctx.workspacePackages.push({ name: pkg.name, dir, entries, exports: parsePackageExports(dir, pkg.exports) });
  }

  return ctx;
}

/** Per-file cache of parsed specifiers, keyed by mtime+size. Reused across analyses in watch mode. */
export class ImportCache {
  private entries = new Map<string, { key: string; specifiers: string[] }>();

  async get(root: string, file: string): Promise<string[]> {
    const abs = path.join(root, file);
    let stat;
    try {
      stat = await fs.stat(abs);
    } catch {
      return [];
    }
    const key = `${stat.mtimeMs}:${stat.size}`;
    const cached = this.entries.get(file);
    if (cached && cached.key === key) return cached.specifiers;
    if (stat.size > 2 * 1024 * 1024) return [];
    const specifiers = parseImports(await fs.readFile(abs, 'utf8'));
    this.entries.set(file, { key, specifiers });
    return specifiers;
  }
}

export interface BuildGraphOptions {
  /** Paths that no longer exist (deleted / renamed-away) but should still be resolvable, so dependents stay visible. */
  extraKnownFiles?: string[];
  cache?: ImportCache;
}

export async function buildDependencyGraph(root: string, files: string[], options: BuildGraphOptions = {}): Promise<DependencyGraph> {
  const ctx = await createResolverContext(root, files, options.extraKnownFiles);
  const cache = options.cache ?? new ImportCache();
  const sources = files.filter(isSourceFile);
  const edges: DependencyEdge[] = [];
  const external: Record<string, string[]> = {};
  const unresolved: UnresolvedImport[] = [];

  const parsed = await Promise.all(sources.map(async (file) => ({ file, specifiers: await cache.get(root, file) })));

  for (const { file, specifiers } of parsed) {
    const ext = new Set<string>();
    for (const specifier of specifiers) {
      const res = resolveImport(file, specifier, ctx);
      if (res.kind === 'internal') {
        if (res.path !== file) edges.push({ from: file, to: res.path, specifier });
      } else if (res.kind === 'external') ext.add(res.packageName);
      else if (res.kind === 'unresolved') unresolved.push({ from: file, specifier });
    }
    if (ext.size) external[file] = [...ext].sort();
  }

  const nodes = unique([...sources, ...edges.map((e) => e.to)]).sort();
  return { nodes, edges, external, unresolved };
}

export function dependenciesOf(graph: DependencyGraph, file: string): DependencyEdge[] {
  return graph.edges.filter((e) => e.from === file);
}

export function dependentsOf(graph: DependencyGraph, file: string): DependencyEdge[] {
  return graph.edges.filter((e) => e.to === file);
}

/** Files ranked by number of direct dependents (fan-in). */
export function topHubs(graph: DependencyGraph, limit = 10): { file: string; dependents: number }[] {
  const counts = new Map<string, number>();
  for (const e of graph.edges) counts.set(e.to, (counts.get(e.to) ?? 0) + 1);
  return [...counts.entries()]
    .map(([file, dependents]) => ({ file, dependents }))
    .sort((a, b) => b.dependents - a.dependents || a.file.localeCompare(b.file))
    .slice(0, limit);
}
