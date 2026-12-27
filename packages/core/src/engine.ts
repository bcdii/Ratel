import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { diffContracts } from './contracts.js';
import { buildDependencyGraph, ImportCache } from './dependency.js';
import { parsePatch, type ParsedPatch } from './diff.js';
import { currentBranch, getChanges, getPatch, headSha, isGitRepo, readAtRevision, resolveRevision } from './git.js';
import { buildImpactGraph } from './impact-graph.js';
import { assessScope } from './intent.js';
import { diffPackageJson } from './manifest.js';
import { evaluateRisks, type ProtectionRule } from './protection.js';
import { isIgnoredPath, listProjectFiles, resolveProjectRoot } from './scanner.js';
import { SymbolTracer } from './symbols.js';
import type { AnalysisReport, ChangedFile, ChangeIntent, ContractChange, ManifestChange, Severity } from './types.js';
import { isSourceFile, maxSeverity, SEVERITY_ORDER } from './util.js';

export interface AnalyzeOptions {
  /** Any path inside the project. */
  root: string;
  /** Revision to compare the working tree against. Default: HEAD. */
  base?: string;
  intent?: ChangeIntent;
  /** Maximum depth of transitive impact. Default: 10. */
  maxDepth?: number;
  /** Reuse parsed imports across runs (watch mode). */
  cache?: ImportCache;
  rules?: ProtectionRule[];
}

const MAX_PATCH_BYTES = 512 * 1024;

async function readCurrent(root: string, file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path.join(root, file), 'utf8');
  } catch {
    return undefined;
  }
}

export class AnalysisError extends Error {}

export async function analyze(options: AnalyzeOptions): Promise<AnalysisReport> {
  const started = Date.now();
  const root = await resolveProjectRoot(options.root);
  if (!(await isGitRepo(root))) {
    throw new AnalysisError(`${root} is not a git repository. Ratel uses git to know what changed (run "git init" first).`);
  }

  const head = await headSha(root);
  let base: string | null = null;
  if (options.base && options.base !== 'HEAD') {
    base = (await resolveRevision(root, options.base)) ?? null;
    if (!base) throw new AnalysisError(`Unknown revision: ${options.base}`);
  } else {
    base = head ?? null;
  }

  const [allChanges, files, branch] = await Promise.all([getChanges(root, base), listProjectFiles(root), currentBranch(root)]);
  const changes = allChanges.filter((c) => !isIgnoredPath(c.path));
  await Promise.all(
    changes.map(async (c) => {
      if (c.status === 'deleted') return;
      try {
        c.modifiedAt = (await fs.stat(path.join(root, c.path))).mtime.toISOString();
      } catch {
        // vanished between diff and stat
      }
    }),
  );

  const removedPaths = new Set<string>();
  for (const c of changes) {
    if (c.status === 'deleted') removedPaths.add(c.path);
    if (c.status === 'renamed' && c.oldPath) removedPaths.add(c.oldPath);
  }

  const graph = await buildDependencyGraph(root, files, {
    extraKnownFiles: [...removedPaths],
    ...(options.cache ? { cache: options.cache } : {}),
  });

  // Patches
  const patches = new Map<string, ParsedPatch>();
  const hash = createHash('sha1');
  const patchTexts = new Map<string, string>();
  await Promise.all(
    changes.map(async (c) => {
      const patch = await getPatch(root, base, c);
      patchTexts.set(c.path, patch ?? '');
      if (patch && patch.length <= MAX_PATCH_BYTES) patches.set(c.path, parsePatch(patch));
    }),
  );
  hash.update(String(base));
  for (const c of [...changes].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(`\0${c.status}\0${c.oldPath ?? ''}\0${c.path}\0${patchTexts.get(c.path) ?? ''}`);
  }
  const fingerprint = hash.digest('hex').slice(0, 16);

  // Contracts & manifests
  const contracts: ContractChange[] = [];
  const manifests: ManifestChange[] = [];
  await Promise.all(
    changes.map(async (c: ChangedFile) => {
      const isManifest = path.posix.basename(c.path) === 'package.json';
      if (!isSourceFile(c.path) && !isManifest) return;
      const before = base && c.status !== 'added' ? await readAtRevision(root, base, c.oldPath ?? c.path) : undefined;
      const after = c.status === 'deleted' ? undefined : await readCurrent(root, c.path);
      if (isManifest) manifests.push(...diffPackageJson(c.path, before, after));
      else {
        try {
          contracts.push(...diffContracts(c.path, before, after));
        } catch {
          // unparsable file: no contract information
        }
      }
    }),
  );
  contracts.sort((a, b) => a.file.localeCompare(b.file) || a.symbol.localeCompare(b.symbol));
  manifests.sort((a, b) => a.file.localeCompare(b.file) || a.section.localeCompare(b.section) || a.name.localeCompare(b.name));

  // Impact
  const changedPaths = [...new Set([...changes.map((c) => c.path), ...removedPaths])];
  const maxDepth = options.maxDepth ?? 10;
  const tracer = new SymbolTracer(root, graph, { contracts, removedPaths });
  const impact = await tracer.impact(changedPaths, maxDepth);

  const dependentCounts = new Map<string, number>();
  const directDependents = new Map<string, string[]>();
  for (const file of changedPaths) {
    if (!isSourceFile(file)) continue;
    const single = await tracer.impact([file], maxDepth);
    dependentCounts.set(file, single.direct.length + single.transitive.length);
    directDependents.set(file, single.direct.map((d) => d.path));
  }
  // A renamed file's dependents are those of its old path too.
  for (const c of changes) {
    if (c.status === 'renamed' && c.oldPath) {
      const merged = [...new Set([...(directDependents.get(c.path) ?? []), ...(directDependents.get(c.oldPath) ?? [])])];
      directDependents.set(c.path, merged);
    }
  }

  const impactGraph = await buildImpactGraph({ root, graph, changes, impact, tracer, removedPaths, manifests });

  const scope = options.intent ? assessScope(options.intent, changes, graph, patches) : undefined;

  const risks = evaluateRisks(
    { changes, patches, graph, impact, contracts, manifests, removedPaths, dependentCounts, directDependents, ...(scope ? { scope } : {}) },
    options.rules,
  ).sort((a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity));

  const risksBySeverity = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0])) as Record<Severity, number>;
  for (const r of risks) risksBySeverity[r.severity]++;

  let name = path.basename(root);
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { name?: unknown };
    if (typeof pkg.name === 'string') name = pkg.name;
  } catch {
    // no root manifest
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    project: { root, name, ...(branch ? { branch } : {}), ...(head ? { head } : {}) },
    base,
    ...(options.intent ? { intent: options.intent } : {}),
    summary: {
      filesChanged: changes.length,
      additions: changes.reduce((n, c) => n + c.additions, 0),
      deletions: changes.reduce((n, c) => n + c.deletions, 0),
      contractChanges: contracts.filter((c) => c.change !== 'added' && !c.compatible).length,
      directlyImpacted: impact.direct.length,
      transitivelyImpacted: impact.transitive.length,
      risksBySeverity,
      highestSeverity: maxSeverity(risks.map((r) => r.severity)),
    },
    changes,
    contracts,
    manifests,
    impact,
    risks,
    ...(scope ? { scope } : {}),
    graph: impactGraph,
    fingerprint,
  };
}
