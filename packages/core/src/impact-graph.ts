import { promises as fs } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { packageNameOf } from './dependency.js';
import type {
  ChangedFile,
  ContractChange,
  DependencyGraph,
  ImpactGraph,
  ImpactGraphEdge,
  ImpactGraphNode,
  ImpactResult,
  ImportBinding,
  ManifestChange,
  SymbolUse,
} from './types.js';
import { isSourceFile, isTestFile } from './util.js';

const MAX_USES = 6;

/**
 * What a file imports from each module specifier: named symbols, `default`,
 * or `*` (namespace import, `export *`, require, dynamic import: the whole module),
 * plus where the import is and where the imported names are used (evidence).
 */
export function extractImportBindings(content: string, fileName: string): Map<string, ImportBinding> {
  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const lines = content.split('\n');
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const out = new Map<string, ImportBinding>();
  /** local identifier -> [specifier, imported name ('*' for namespaces)] */
  const locals = new Map<string, [string, string]>();

  const add = (specifier: string, kind: ImportBinding['kind'], names: string[], line: number) => {
    const cur = out.get(specifier);
    if (!cur) out.set(specifier, { kind, symbols: [...new Set(names)], line, uses: [] });
    else {
      cur.symbols = [...new Set([...cur.symbols, ...names])];
      if (cur.kind === 'side-effect') cur.kind = kind;
    }
  };

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const clause = st.importClause;
      if (!clause) {
        add(spec, 'side-effect', [], lineOf(st));
        continue;
      }
      const names: string[] = [];
      if (clause.name) {
        names.push('default');
        locals.set(clause.name.text, [spec, 'default']);
      }
      const nb = clause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) {
        names.push('*');
        locals.set(nb.name.text, [spec, '*']);
      }
      if (nb && ts.isNamedImports(nb))
        for (const el of nb.elements) {
          const imported = (el.propertyName ?? el.name).text;
          names.push(imported);
          locals.set(el.name.text, [spec, imported]);
        }
      add(spec, 'import', names, lineOf(st));
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const names: string[] = [];
      if (!st.exportClause || ts.isNamespaceExport(st.exportClause)) names.push('*');
      else for (const el of st.exportClause.elements) names.push((el.propertyName ?? el.name).text);
      add(spec, 're-export', names, lineOf(st));
    } else if (ts.isImportEqualsDeclaration(st) && ts.isExternalModuleReference(st.moduleReference)) {
      const e = st.moduleReference.expression;
      if (ts.isStringLiteral(e)) {
        add(e.text, 'require', ['*'], lineOf(st));
        locals.set(st.name.text, [e.text, '*']);
      }
    }
  }

  const isDeclarationName = (id: ts.Identifier) => {
    const p = id.parent;
    return (
      ts.isImportSpecifier(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p) ||
      ts.isExportSpecifier(p) ||
      (ts.isBindingElement(p) && p.name === id) ||
      (ts.isVariableDeclaration(p) && p.name === id) ||
      (ts.isPropertyAccessExpression(p) && p.name === id) ||
      (ts.isPropertyAssignment(p) && p.name === id)
    );
  };

  const visit = (node: ts.Node) => {
    // require('x') / import('x') anywhere in the file
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
      const spec = (node.arguments[0] as ts.StringLiteralLike).text;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(spec, 'dynamic', ['*'], lineOf(node));
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        // const { a, b } = require('x') names what is used
        const parent = node.parent;
        if (parent && ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
          const names = parent.name.elements.map((el) => (el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : '*'));
          add(spec, 'require', names, lineOf(node));
          for (const el of parent.name.elements) if (ts.isIdentifier(el.name)) locals.set(el.name.text, [spec, el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text]);
        } else {
          add(spec, 'require', ['*'], lineOf(node));
          if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) locals.set(parent.name.text, [spec, '*']);
        }
      }
    }
    // Uses of imported names: the evidence of how the dependency is used.
    if (ts.isIdentifier(node) && !isDeclarationName(node)) {
      const local = locals.get(node.text);
      const binding = local && out.get(local[0]);
      if (local && binding && binding.uses!.length < MAX_USES) {
        let symbol = local[1];
        if (symbol === '*' && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) symbol = node.parent.name.text;
        const line = lineOf(node);
        if (!binding.uses!.some((u) => u.line === line && u.symbol === symbol)) {
          binding.uses!.push({ symbol, line, text: (lines[line - 1] ?? '').trim().slice(0, 160) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Changed non-code files that still belong on the map: configuration and manifests. */
export function isConfigFile(p: string): boolean {
  const base = path.posix.basename(p);
  return /\.(json|jsonc|ya?ml|toml|ini)$/.test(base) || /^\.env(\.|$)/.test(base) || /\.config\.[cm]?[jt]s$/.test(base) || /^\.[\w-]+rc(\.\w+)?$/.test(base) || /^(Dockerfile|docker-compose\.ya?ml)$/.test(base);
}

export interface ImpactGraphInput {
  root: string;
  graph: DependencyGraph;
  changes: ChangedFile[];
  impact: ImpactResult;
  contracts: ContractChange[];
  removedPaths: Set<string>;
  manifests?: ManifestChange[];
  /** Upper bound on nodes; the farthest dependents are dropped first. Default 80. */
  maxNodes?: number;
}

/**
 * The part of the dependency graph that matters for this change:
 * changed files, what they import (files and packages), and everything that depends on them,
 * with the symbols that tie each pair together and where in the code that happens.
 * Every edge comes from a real import found in the code (or a manifest entry for packages).
 */
export async function buildImpactGraph(input: ImpactGraphInput): Promise<ImpactGraph> {
  const { root, graph, changes, impact, contracts, removedPaths } = input;
  const maxNodes = input.maxNodes ?? 80;
  const nodes = new Map<string, ImpactGraphNode>();
  let truncated = 0;
  const room = () => {
    if (nodes.size < maxNodes) return true;
    truncated++;
    return false;
  };

  const changeByPath = new Map(changes.map((c) => [c.path, c]));
  for (const c of changes) {
    if (c.status === 'renamed' && c.oldPath) changeByPath.set(c.oldPath, c);
  }
  const allChanged = [...new Set([...changes.map((c) => c.path), ...removedPaths])];
  const changedSource = allChanged.filter((p) => isSourceFile(p));
  for (const p of [...changedSource, ...allChanged.filter((p) => !isSourceFile(p) && isConfigFile(p))]) {
    const c = changeByPath.get(p);
    nodes.set(p, {
      path: p,
      role: 'changed',
      state: 'changed',
      distance: 0,
      ...(c ? { status: removedPaths.has(p) && c.path !== p ? 'deleted' : c.status } : { status: 'deleted' as const }),
      isTest: isTestFile(p),
      ...(isSourceFile(p) ? {} : { kind: 'config' as const }),
    });
  }

  // Dependents, nearest first, within budget.
  for (const d of [...impact.direct, ...impact.transitive]) {
    if (room()) nodes.set(d.path, { path: d.path, role: 'dependent', state: 'ok', distance: d.distance, isTest: isTestFile(d.path), via: d.via });
  }

  // What the changed files import (context: "related").
  const changedSet = new Set(changedSource);
  for (const e of graph.edges) {
    if (!changedSet.has(e.from) || nodes.has(e.to)) continue;
    if (room()) nodes.set(e.to, { path: e.to, role: 'dependency', state: 'related', distance: -1, isTest: isTestFile(e.to) });
  }

  // Bindings (symbols + evidence) for every importer on the map.
  const importers = [...new Set([...graph.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)).map((e) => e.from), ...changedSource])];
  const bindings = new Map<string, Map<string, ImportBinding>>();
  await Promise.all(
    importers.map(async (file) => {
      try {
        const text = await fs.readFile(path.join(root, file), 'utf8');
        if (text.length <= 2 * 1024 * 1024) bindings.set(file, extractImportBindings(text, file));
      } catch {
        // unreadable or deleted: edge stays, symbols unknown
      }
    }),
  );

  const edges: ImpactGraphEdge[] = [];

  // External packages used by changed files (and new ones declared in a changed manifest).
  const addedPackages = new Map<string, string>();
  for (const m of input.manifests ?? []) {
    if (m.change === 'added' && /dependencies$/i.test(m.section)) addedPackages.set(m.name, m.file);
  }
  for (const file of changedSource) {
    const external = new Set(graph.external[file] ?? []);
    const fileBindings = bindings.get(file);
    if (!fileBindings) continue;
    for (const [specifier, b] of fileBindings) {
      if (specifier.startsWith('.') || specifier.startsWith('/')) continue;
      const pkg = packageNameOf(specifier);
      if (!external.has(pkg)) continue;
      const id = `npm:${pkg}`;
      if (!nodes.has(id)) {
        if (!room()) continue;
        nodes.set(id, { path: id, role: 'dependency', state: 'related', distance: -1, isTest: false, kind: 'package', ...(addedPackages.has(pkg) ? { isNew: true } : {}) });
      }
      edges.push({ from: file, to: id, specifier, kind: b.kind, symbols: b.symbols, relation: 'dependency', ...(b.line ? { line: b.line } : {}), ...(b.uses?.length ? { uses: b.uses } : {}) });
    }
  }
  for (const [pkg, manifest] of addedPackages) {
    const id = `npm:${pkg}`;
    if (nodes.has(id) && nodes.has(manifest)) edges.push({ from: manifest, to: id, specifier: pkg, kind: 'manifest', symbols: [], relation: 'dependency' });
  }

  const affected = new Map<string, Map<string, 'removed' | 'changed'>>();
  for (const c of contracts) {
    if (c.change === 'added' || c.compatible) continue;
    const m = affected.get(c.file) ?? new Map<string, 'removed' | 'changed'>();
    m.set(c.symbol, c.change === 'removed' ? 'removed' : 'changed');
    affected.set(c.file, m);
  }

  const seen = new Set<string>();
  for (const e of graph.edges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    const key = `${e.from}\0${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const b = bindings.get(e.from)?.get(e.specifier);
    const symbols = b?.symbols ?? [];
    const target = affected.get(e.to);
    const hits: { symbol: string; change: 'removed' | 'changed' }[] = [];
    const wholeModule = symbols.includes('*') || !b;
    if (target) {
      for (const [symbol, change] of target) if (wholeModule || symbols.includes(symbol)) hits.push({ symbol, change });
    }
    const deleted = removedPaths.has(e.to);
    const exact = !wholeModule;
    const relation: ImpactGraphEdge['relation'] = deleted || hits.some((h) => h.change === 'removed' && exact)
      ? 'broken'
      : hits.length
        ? 'potential'
        : changedSet.has(e.from) && !changedSet.has(e.to)
          ? 'dependency'
          : !b
            ? 'unknown'
            : 'dependent';
    edges.push({
      from: e.from,
      to: e.to,
      specifier: e.specifier,
      kind: b?.kind ?? 'unknown',
      symbols,
      relation,
      ...(b?.line ? { line: b.line } : {}),
      ...(b?.uses?.length ? { uses: b.uses } : {}),
      ...(hits.length ? { affected: hits } : {}),
      ...(deleted ? { targetDeleted: true } : {}),
    });

    // A dependent that imports a removed symbol or a deleted file breaks; a changed signature is a potential impact.
    const node = nodes.get(e.from);
    if (node && node.role === 'dependent') {
      if (relation === 'broken') node.state = 'broken';
      else if (relation === 'potential' && node.state !== 'broken') node.state = 'attention';
    }
  }

  const order: Record<ImpactGraphNode['role'], number> = { changed: 0, dependency: 1, dependent: 2 };
  return {
    nodes: [...nodes.values()].sort((a, b) => order[a.role] - order[b.role] || a.distance - b.distance || a.path.localeCompare(b.path)),
    edges,
    truncated,
  };
}

