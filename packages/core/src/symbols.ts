import { promises as fs } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { extractExports } from './contracts.js';
import type { AffectedSymbol, ContractChange, DependencyGraph, ImpactedFile, ImpactResult } from './types.js';
import { isSourceFile } from './util.js';

const MAX_BYTES = 2 * 1024 * 1024;

/** A name a module passes along from another module without using it in its own code. */
interface Forward {
  /** Name in the source module; '*' for the whole module. */
  imported: string;
  /** Name it is exported as; '*' for `export * from`. */
  exported: string;
}

interface ModuleLink {
  /** Names used by the file's own code; '*' when the whole module is used. */
  uses: Set<string>;
  forwards: Forward[];
}

export interface ModuleRecord {
  links: Map<string, ModuleLink>;
  /** Exported names, except those that come from `export * from`. */
  names: Set<string>;
  /** The exported names cannot be fully listed (`export =`, nested destructuring, ...). */
  opaque: boolean;
}

/** Separates what a file uses itself from what it only re-exports. */
export function parseModuleRecord(content: string, fileName: string): ModuleRecord {
  const links = new Map<string, ModuleLink>();
  const link = (specifier: string): ModuleLink => {
    let l = links.get(specifier);
    if (!l) links.set(specifier, (l = { uses: new Set(), forwards: [] }));
    return l;
  };

  const names = new Set<string>();
  let opaque = false;
  for (const name of extractExports(content, fileName).keys()) {
    if (name.startsWith('* from ')) continue;
    if (name === 'export=' || /[{[]/.test(name)) opaque = true;
    names.add(name);
  }

  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
  const locals = new Map<string, { specifier: string; imported: string; used: boolean; exported: string[] }>();

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const specifier = st.moduleSpecifier.text;
      const clause = st.importClause;
      const bind = (local: string, imported: string) => locals.set(local, { specifier, imported, used: false, exported: [] });
      const l = link(specifier);
      // A side-effect import runs the whole module.
      if (!clause) l.uses.add('*');
      if (clause?.name) bind(clause.name.text, 'default');
      const nb = clause?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) bind(nb.name.text, '*');
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) bind(el.name.text, (el.propertyName ?? el.name).text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const l = link(st.moduleSpecifier.text);
      if (!st.exportClause) l.forwards.push({ imported: '*', exported: '*' });
      else if (ts.isNamespaceExport(st.exportClause)) l.forwards.push({ imported: '*', exported: st.exportClause.name.text });
      else for (const el of st.exportClause.elements) l.forwards.push({ imported: (el.propertyName ?? el.name).text, exported: el.name.text });
    } else if (ts.isImportEqualsDeclaration(st)) {
      if (ts.isExternalModuleReference(st.moduleReference) && ts.isStringLiteral(st.moduleReference.expression)) link(st.moduleReference.expression.text).uses.add('*');
      if (st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) names.add(st.name.text);
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isExportDeclaration(node)) {
      // import { a } from './x'; export { a as b };
      if (!node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) locals.get((el.propertyName ?? el.name).text)?.exported.push(el.name.text);
      }
      return;
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals && ts.isIdentifier(node.expression)) {
      locals.get(node.expression.text)?.exported.push('default');
      return;
    }
    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
      const specifier = (node.arguments[0] as ts.StringLiteralLike).text;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) link(specifier).uses.add('*');
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        const parent = node.parent;
        const pattern = ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name) ? parent.name : undefined;
        if (!pattern) link(specifier).uses.add('*');
        else
          for (const el of pattern.elements) {
            const key = el.propertyName ?? el.name;
            link(specifier).uses.add(!el.dotDotDotToken && ts.isIdentifier(key) ? key.text : '*');
          }
      }
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      link(node.argument.literal.text).uses.add('*');
    }
    if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      const local = locals.get(node.text);
      if (local) local.used = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  for (const l of locals.values()) {
    const target = link(l.specifier);
    for (const exported of l.exported) target.forwards.push({ imported: l.imported, exported });
    if (l.used || !l.exported.length) target.uses.add(l.imported);
  }
  return { links, names, opaque };
}

/** Exported names of a file reached by a change, or every one of them. */
type Reach = Set<string> | 'all';

/**
 * Follows symbols through re-exports, so an importer of a barrel (`index.ts`) is tied
 * to the files that declare what it uses, not to everything behind the barrel.
 * Reads files lazily and once: create one per analysis.
 */
export class SymbolTracer {
  private records = new Map<string, Promise<ModuleRecord | undefined>>();
  private exportsMemo = new Map<string, Promise<Set<string> | undefined>>();
  /** importer -> specifier -> file */
  private targets = new Map<string, Map<string, string>>();
  /** file -> importer -> specifiers */
  private importers = new Map<string, Map<string, string[]>>();
  /** Exports whose contract changed incompatibly. */
  private affected = new Map<string, Map<string, AffectedSymbol['change']>>();
  private removedPaths: Set<string>;

  constructor(
    private root: string,
    graph: DependencyGraph,
    changes: { contracts?: ContractChange[]; removedPaths?: Set<string> } = {},
  ) {
    for (const e of graph.edges) {
      const targets = this.targets.get(e.from) ?? new Map<string, string>();
      targets.set(e.specifier, e.to);
      this.targets.set(e.from, targets);
      const importers = this.importers.get(e.to) ?? new Map<string, string[]>();
      importers.set(e.from, [...(importers.get(e.from) ?? []), e.specifier]);
      this.importers.set(e.to, importers);
    }
    for (const c of changes.contracts ?? []) {
      if (c.change === 'added' || c.compatible) continue;
      const m = this.affected.get(c.file) ?? new Map<string, AffectedSymbol['change']>();
      m.set(c.symbol, c.change);
      this.affected.set(c.file, m);
    }
    this.removedPaths = changes.removedPaths ?? new Set();
  }

  private record(file: string): Promise<ModuleRecord | undefined> {
    let r = this.records.get(file);
    if (!r) this.records.set(file, (r = this.load(file)));
    return r;
  }

  private async load(file: string): Promise<ModuleRecord | undefined> {
    if (!isSourceFile(file)) return undefined;
    try {
      const text = await fs.readFile(path.join(this.root, file), 'utf8');
      return text.length <= MAX_BYTES ? parseModuleRecord(text, file) : undefined;
    } catch {
      return undefined; // unreadable or deleted
    }
  }

  private target(file: string, specifier: string): string | undefined {
    return this.targets.get(file)?.get(specifier);
  }

  /** Files behind `export * from` in this module. */
  private stars(file: string, record: ModuleRecord): string[] {
    const out: string[] = [];
    for (const [specifier, l] of record.links) {
      const to = l.forwards.some((f) => f.exported === '*') ? this.target(file, specifier) : undefined;
      if (to) out.push(to);
    }
    return out;
  }

  /** Every name a file exports (including ones this change removed), or undefined when it cannot be known. */
  private exportsOf(file: string): Promise<Set<string> | undefined> {
    let r = this.exportsMemo.get(file);
    if (!r) this.exportsMemo.set(file, (r = this.listExports(file)));
    return r;
  }

  private async listExports(file: string): Promise<Set<string> | undefined> {
    const names = new Set<string>();
    // Grows while iterating: chains of `export *`, cycles included.
    const files = new Set([file]);
    for (const current of files) {
      const record = await this.record(current);
      const changed = this.affected.get(current);
      if (record ? record.opaque : !changed) return undefined;
      for (const n of [...(record?.names ?? []), ...(changed?.keys() ?? [])]) {
        if (n.startsWith('* from ') || (n === 'default' && current !== file)) continue;
        names.add(n);
      }
      if (record) for (const star of this.stars(current, record)) files.add(star);
    }
    return names;
  }

  /** What `importer` exposes to its own dependents once `file` is reached, or undefined when it is not affected. */
  private async spread(importer: string, specifiers: string[], file: string, reach: Reach): Promise<Reach | undefined> {
    const record = await this.record(importer);
    if (!record) return 'all';
    const out = new Set<string>();
    for (const specifier of specifiers) {
      const l = record.links.get(specifier);
      if (!l) return 'all';
      if (reach === 'all' ? l.uses.size : l.uses.has('*') || [...l.uses].some((u) => reach.has(u))) return 'all';
      for (const f of l.forwards) {
        if (f.exported !== '*') {
          if (reach === 'all' || f.imported === '*' || reach.has(f.imported)) out.add(f.exported);
          continue;
        }
        const names = reach === 'all' ? await this.exportsOf(file) : reach;
        if (!names) return 'all';
        // The barrel's own exports win over names coming from `export *`.
        for (const n of names) if (n !== 'default' && !record.names.has(n)) out.add(n);
      }
    }
    return out.size ? out : undefined;
  }

  /**
   * Walks the reverse dependency graph from the changed files, crossing re-exports by symbol:
   * a file that imports a barrel is reached only if it uses something that comes from a changed file.
   * `import * as`, `require` and `import()` count as using the whole module.
   */
  async impact(changed: string[], maxDepth = 10): Promise<ImpactResult> {
    const changedSet = new Set(changed);
    const seen = new Map<string, ImpactedFile>();
    const reached = new Map<string, Reach>(changed.map((c) => [c, 'all']));
    let frontier = [...changedSet];

    for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
      const next = new Set<string>();
      for (const file of frontier) {
        const reach = reached.get(file)!;
        const via = seen.get(file)?.via ?? [file];
        const spreads = await Promise.all(
          [...(this.importers.get(file) ?? [])]
            .filter(([importer]) => reached.get(importer) !== 'all')
            .map(async ([importer, specifiers]) => [importer, await this.spread(importer, specifiers, file, reach)] as const),
        );
        for (const [importer, spread] of spreads) {
          if (!spread) continue;
          const before = reached.get(importer);
          const merged: Reach = spread === 'all' || before === 'all' ? 'all' : new Set([...(before ?? []), ...spread]);
          if (before && merged !== 'all' && merged.size === (before as Set<string>).size) continue;
          reached.set(importer, merged);
          if (!seen.has(importer)) seen.set(importer, { path: importer, distance: depth, via: [...via, importer] });
          next.add(importer);
        }
      }
      frontier = [...next];
    }

    const all = [...seen.values()].sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path));
    return {
      changed: [...changedSet].sort(),
      direct: all.filter((f) => f.distance === 1),
      transitive: all.filter((f) => f.distance > 1),
    };
  }

  /** Whether `name` can still be imported from `file` as the code is now. */
  private async provides(file: string, name: string, visiting: Set<string> = new Set()): Promise<boolean> {
    const key = `${file}\0${name}`;
    if (visiting.has(key)) return false;
    visiting.add(key);
    const record = await this.record(file);
    if (!record) return false;
    if (record.opaque) return true;
    if (record.names.has(name)) {
      const source = this.forwardOf(file, record, name);
      if (!source || source.imported === '*') return true;
      return this.provides(source.file, source.imported, visiting);
    }
    if (name === 'default') return false;
    for (const star of this.stars(file, record)) if (await this.provides(star, name, visiting)) return true;
    return false;
  }

  /** Where an explicit re-export of `name` points to, when it is a project file. */
  private forwardOf(file: string, record: ModuleRecord, name: string): { file: string; imported: string } | undefined {
    for (const [specifier, l] of record.links) {
      const f = l.forwards.find((x) => x.exported === name);
      const to = f && this.target(file, specifier);
      if (f && to) return { file: to, imported: f.imported };
    }
    return undefined;
  }

  /** Contract changes that reach whoever imports `name` ('*' for the whole module) from `file`. */
  async affectedBy(file: string, name: string): Promise<AffectedSymbol[]> {
    if (name !== '*') return this.trace(file, name, file, name, new Set());
    const own = [...(this.affected.get(file) ?? [])].map(([symbol, change]) => ({ symbol, change }));
    const names = (await this.exportsOf(file)) ?? [];
    const out: AffectedSymbol[] = own;
    for (const n of names) {
      if (out.some((a) => a.symbol === n)) continue;
      out.push(...(await this.trace(file, n, file, n, new Set())));
    }
    return out;
  }

  private async trace(file: string, name: string, from: string, as: string, visiting: Set<string>): Promise<AffectedSymbol[]> {
    const key = `${file}\0${name}`;
    if (visiting.has(key)) return [];
    visiting.add(key);

    const origin = file === from ? {} : { file, ...(name === as ? {} : { declaredAs: name }) };
    const change = this.affected.get(file)?.get(name);
    if (change) return [{ symbol: as, change, ...origin }];
    if (file !== from && this.removedPaths.has(file)) return [{ symbol: as, change: 'removed', ...origin }];

    const record = await this.record(file);
    if (!record) return [];
    if (record.names.has(name)) {
      const source = this.forwardOf(file, record, name);
      return source && source.imported !== '*' ? this.trace(source.file, source.imported, from, as, visiting) : [];
    }
    if (name === 'default') return [];
    const hits: AffectedSymbol[] = [];
    // A symbol removed from one file may now come from another one behind the same barrel.
    const available = await this.provides(file, name);
    for (const star of this.stars(file, record)) {
      if (available && !(await this.provides(star, name))) continue;
      hits.push(...(await this.trace(star, name, from, as, visiting)));
    }
    return hits.slice(0, 1);
  }
}

/** `computeImpact` that crosses barrel files by symbol. */
export function traceImpact(root: string, graph: DependencyGraph, changed: string[], maxDepth = 10): Promise<ImpactResult> {
  return new SymbolTracer(root, graph).impact(changed, maxDepth);
}
