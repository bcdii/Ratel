import path from 'node:path';
import type { ParsedPatch } from './diff.js';
import { INSTALL_SCRIPTS, LOCKFILE_NAMES } from './manifest.js';
import type {
  ChangedFile,
  ContractChange,
  DependencyGraph,
  Evidence,
  ImpactResult,
  ManifestChange,
  Risk,
  ScopeAssessment,
  Severity,
} from './types.js';
import { isSourceFile, isTestFile } from './util.js';

export interface ProtectionContext {
  changes: ChangedFile[];
  patches: Map<string, ParsedPatch>;
  graph: DependencyGraph;
  impact: ImpactResult;
  contracts: ContractChange[];
  manifests: ManifestChange[];
  /** Paths that disappeared: deleted files and old paths of renames. */
  removedPaths: Set<string>;
  /** Dependent count (direct + transitive) per changed file. */
  dependentCounts: Map<string, number>;
  /** Direct dependents per changed file. */
  directDependents: Map<string, string[]>;
  scope?: ScopeAssessment[];
}

export interface ProtectionRule {
  id: string;
  evaluate(ctx: ProtectionContext): Omit<Risk, 'id' | 'rule'>[];
}

type RiskParams = NonNullable<Risk['params']>;

const MAX_EVIDENCE = 8;

function listEvidence<T>(items: T[], map: (item: T) => Evidence): Evidence[] {
  const ev = items.slice(0, MAX_EVIDENCE).map(map);
  if (items.length > MAX_EVIDENCE) ev.push({ kind: 'file', detail: `… and ${items.length - MAX_EVIDENCE} more` });
  return ev;
}

const contractRemoved: ProtectionRule = {
  id: 'contract.removed-export',
  evaluate(ctx) {
    return ctx.contracts
      .filter((c) => c.change === 'removed' && !ctx.removedPaths.has(c.file))
      .map((c) => {
        const dependents = ctx.directDependents.get(c.file) ?? [];
        return {
          severity: dependents.length ? 'high' : 'medium',
          title: `Export removed: ${c.symbol}`,
          params: { symbol: c.symbol, file: c.file, count: dependents.length },
          description: dependents.length
            ? `\`${c.symbol}\` was removed from ${c.file}, which is imported by ${dependents.length} file(s). Any of them using it will break.`
            : `\`${c.symbol}\` was removed from ${c.file}. No internal importer found, but external consumers may rely on it.`,
          files: [c.file, ...dependents],
          evidence: [
            { kind: 'contract', file: c.file, detail: `before: ${c.symbol} ${c.before ?? ''}`.trim() },
            ...listEvidence(dependents, (d) => ({ kind: 'dependency' as const, file: d, detail: `${d} imports ${c.file}` })),
          ],
        };
      });
  },
};

const contractChanged: ProtectionRule = {
  id: 'contract.changed-signature',
  evaluate(ctx) {
    return ctx.contracts
      .filter((c) => c.change === 'changed')
      .map((c) => {
        const dependents = ctx.directDependents.get(c.file) ?? [];
        if (c.compatible) {
          return {
            severity: 'info' as Severity,
            title: `Signature extended (backward compatible): ${c.symbol}`,
            params: { symbol: c.symbol, file: c.file, compatible: 1 } as RiskParams,
            description: `\`${c.symbol}\` in ${c.file} only gained optional parameters. Existing callers keep working.`,
            files: [c.file],
            evidence: [
              { kind: 'contract' as const, file: c.file, detail: `before: ${c.before}` },
              { kind: 'contract' as const, file: c.file, detail: `after:  ${c.after}` },
            ],
          };
        }
        return {
          // An incompatible change with importers is likely to break them; with none it may still break external users.
          severity: (dependents.length ? 'high' : 'medium') as Severity,
          title: `Signature changed: ${c.symbol}`,
          params: { symbol: c.symbol, kind: c.symbolKind, file: c.file, count: dependents.length } as RiskParams,
          description: `The public contract of \`${c.symbol}\` (${c.symbolKind}) in ${c.file} changed. ${
            dependents.length ? `${dependents.length} file(s) import this module.` : 'No internal importer found.'
          }`,
          files: [c.file, ...dependents],
          evidence: [
            { kind: 'contract', file: c.file, detail: `before: ${c.before}` },
            { kind: 'contract', file: c.file, detail: `after:  ${c.after}` },
            ...listEvidence(dependents, (d) => ({ kind: 'dependency' as const, file: d, detail: `${d} imports ${c.file}` })),
          ],
        };
      });
  },
};

const danglingImport: ProtectionRule = {
  id: 'dependency.dangling-import',
  evaluate(ctx) {
    const byTarget = new Map<string, { from: string; specifier: string }[]>();
    const changedNow = new Set(ctx.changes.filter((c) => c.status !== 'deleted').map((c) => c.path));
    for (const e of ctx.graph.edges) {
      if (!ctx.removedPaths.has(e.to)) continue;
      // a file that is itself removed doesn't count
      if (ctx.removedPaths.has(e.from) && !changedNow.has(e.from)) continue;
      const list = byTarget.get(e.to) ?? [];
      list.push({ from: e.from, specifier: e.specifier });
      byTarget.set(e.to, list);
    }
    return [...byTarget.entries()].map(([target, importers]) => {
      const renamed = ctx.changes.find((c) => c.oldPath === target);
      return {
        severity: 'high' as Severity,
        title: renamed ? `Imports still point to old path ${target}` : `Imports point to deleted file ${target}`,
        params: { target, count: importers.length, ...(renamed ? { renamedTo: renamed.path } : {}) },
        description: renamed
          ? `${target} was renamed to ${renamed.path}, but ${importers.length} file(s) still import the old path.`
          : `${target} was deleted, but ${importers.length} file(s) still import it.`,
        files: [target, ...importers.map((i) => i.from)],
        evidence: listEvidence(importers, (i) => ({ kind: 'dependency' as const, file: i.from, detail: `import '${i.specifier}'` })),
      };
    });
  },
};

const unresolvedImport: ProtectionRule = {
  id: 'dependency.unresolved-import',
  evaluate(ctx) {
    const out: Omit<Risk, 'id' | 'rule'>[] = [];
    for (const c of ctx.changes) {
      if (c.status === 'deleted') continue;
      const added = ctx.patches.get(c.path)?.added ?? [];
      const broken = ctx.graph.unresolved.filter((u) => u.from === c.path);
      for (const u of broken) {
        const line = added.find((l) => l.text.includes(u.specifier));
        if (!line) continue; // only flag imports introduced by this change
        out.push({
          severity: 'high',
          title: `Unresolved import '${u.specifier}'`,
          params: { specifier: u.specifier, file: c.path },
          description: `${c.path} imports '${u.specifier}', which does not resolve to any file in the project.`,
          files: [c.path],
          evidence: [{ kind: 'diff', file: c.path, line: line.line, detail: line.text.trim() }],
        });
      }
    }
    return out;
  },
};

const manifestDeps: ProtectionRule = {
  id: 'manifest.dependency-changed',
  evaluate(ctx) {
    const deps = ctx.manifests.filter((m) => m.section !== 'scripts');
    const byFile = new Map<string, ManifestChange[]>();
    for (const m of deps) byFile.set(m.file, [...(byFile.get(m.file) ?? []), m]);
    return [...byFile.entries()].map(([file, list]) => ({
      severity: list.some((m) => m.section === 'dependencies' || m.section === 'peerDependencies') ? 'medium' : 'low',
      title: `Dependencies changed in ${file}`,
      params: {
        file,
        count: list.length,
        added: list.filter((m) => m.change === 'added').length,
        removed: list.filter((m) => m.change === 'removed').length,
        updated: list.filter((m) => m.change === 'changed').length,
      },
      description: `${list.length} dependency change(s): ${list.filter((m) => m.change === 'added').length} added, ${
        list.filter((m) => m.change === 'removed').length
      } removed, ${list.filter((m) => m.change === 'changed').length} updated.`,
      files: [file],
      evidence: listEvidence(list, (m) => ({
        kind: 'manifest' as const,
        file,
        detail: `${m.section}.${m.name}: ${m.change === 'added' ? `+ ${m.after}` : m.change === 'removed' ? `- ${m.before}` : `${m.before} → ${m.after}`}`,
      })),
    }));
  },
};

const installScripts: ProtectionRule = {
  id: 'manifest.install-script',
  evaluate(ctx) {
    return ctx.manifests
      .filter((m) => m.section === 'scripts' && INSTALL_SCRIPTS.has(m.name) && m.change !== 'removed')
      .map((m) => ({
        severity: 'high' as Severity,
        title: `Install lifecycle script ${m.change}: ${m.name}`,
        params: { name: m.name, change: m.change },
        description: `\`${m.name}\` runs automatically on install. Review it carefully: it executes on every machine that installs this package.`,
        files: [m.file],
        evidence: [{ kind: 'manifest' as const, file: m.file, detail: `scripts.${m.name}: ${m.after}` }],
      }));
  },
};

const lockfileOnly: ProtectionRule = {
  id: 'manifest.lockfile-only',
  evaluate(ctx) {
    const lockfiles = ctx.changes.filter((c) => LOCKFILE_NAMES.has(path.posix.basename(c.path)));
    const manifestChanged = ctx.changes.some((c) => path.posix.basename(c.path) === 'package.json');
    if (!lockfiles.length || manifestChanged) return [];
    return [
      {
        severity: 'low',
        title: 'Lockfile changed without manifest change',
        params: {},
        description: 'Resolved dependency versions changed while package.json did not. This may be an unintended reinstall or upgrade.',
        files: lockfiles.map((l) => l.path),
        evidence: lockfiles.map((l) => ({ kind: 'file' as const, file: l.path, detail: `+${l.additions} −${l.deletions}` })),
      },
    ];
  },
};

const SENSITIVE_FILE = /(^|\/)(\.env(\..+)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|ed25519|ecdsa)|\.npmrc|\.pypirc|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/i;
const ENV_EXAMPLE = /\.env\.(example|sample|template|dist)$/i;

const sensitiveFile: ProtectionRule = {
  id: 'security.sensitive-file',
  evaluate(ctx) {
    return ctx.changes
      .filter((c) => c.status !== 'deleted' && SENSITIVE_FILE.test(c.path) && !ENV_EXAMPLE.test(c.path))
      .map((c) => ({
        severity: 'critical' as Severity,
        title: `Sensitive file ${c.status}: ${c.path}`,
        params: { file: c.path, status: c.status },
        description: 'Files like this usually hold credentials or keys and should not be created or modified by an automated change without review.',
        files: [c.path],
        evidence: [{ kind: 'file' as const, file: c.path, detail: `status: ${c.status}${c.untracked ? ' (untracked)' : ''}` }],
      }));
  },
};

/** Config-like files where `NAME=value` lines are plain assignments, not code. */
const ASSIGNMENT_FILE = /(^|\/)(\.env[^/]*|Dockerfile[^/]*|docker-compose[^/]*)$|\.(env|ini|cfg|conf|properties|toml|ya?ml|sh)$/i;

const SECRET_PATTERNS: { name: string; re: RegExp; files?: RegExp }[] = [
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Stripe key', re: /\b[rs]k_(live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'API key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  {
    name: 'hardcoded credential',
    re: /\b(api[_-]?key|secret|password|passwd|token|auth[_-]?token|access[_-]?key)\b\s*[:=]\s*['"][^'"\s]{8,}['"]/i,
  },
  {
    name: 'credential in config',
    re: /^\s*(export\s+)?[\w.-]*(secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*\s*[=:]\s*(?!\$\{|\$\(|<|['"]?\s*$)['"]?[^\s'"#]{6,}/i,
    files: ASSIGNMENT_FILE,
  },
];

/** Keeps just enough of a value to recognise it: short values are hidden entirely. */
function mask(v: string): string {
  return v.length <= 10 ? '•'.repeat(Math.min(v.length, 8)) : `${v.slice(0, 4)}…${v.slice(-2)}`;
}

/** Evidence must never repeat the secret it points at. */
function redact(text: string): string {
  return text
    .trim()
    .replace(/(['"])([^'"]{4,})\1/g, (_, q: string, v: string) => `${q}${mask(v)}${q}`)
    .replace(/([=:]\s*)([^\s'"#,;•…]{4,})/g, (_, sep: string, v: string) => `${sep}${mask(v)}`)
    .replace(/[A-Za-z0-9_+/-]{20,}/g, (v) => (/\d/.test(v) && /[A-Za-z]/.test(v) ? mask(v) : v))
    .slice(0, 160);
}

const secretPattern: ProtectionRule = {
  id: 'security.secret-pattern',
  evaluate(ctx) {
    const out: Omit<Risk, 'id' | 'rule'>[] = [];
    for (const [file, patch] of ctx.patches) {
      const hits: Evidence[] = [];
      for (const line of patch.added) {
        const p = SECRET_PATTERNS.find((s) => (!s.files || s.files.test(file)) && s.re.test(line.text));
        if (p) hits.push({ kind: 'diff', file, line: line.line, detail: `${p.name}: ${redact(line.text)}` });
      }
      if (hits.length)
        out.push({
          severity: 'high',
          title: `Possible secret added in ${file}`,
          params: { file },
          description: 'An added line looks like a credential. Secrets should come from environment or a secret manager, never from source.',
          files: [file],
          evidence: hits.slice(0, MAX_EVIDENCE),
        });
    }
    return out;
  },
};

const SUSPICIOUS: { name: string; re: RegExp }[] = [
  { name: 'eval()', re: /\beval\s*\(/ },
  { name: 'new Function()', re: /\bnew\s+Function\s*\(/ },
  { name: 'type check suppressed', re: /@ts-(ignore|nocheck)\b/ },
  { name: 'lint rule disabled', re: /eslint-disable/ },
  { name: 'focused/skipped test', re: /\b(describe|it|test)\.(only|skip)\s*\(/ },
  { name: 'child process', re: /\b(child_process|execSync|spawnSync)\b/ },
];

const suspiciousPattern: ProtectionRule = {
  id: 'code.suspicious-pattern',
  evaluate(ctx) {
    const out: Omit<Risk, 'id' | 'rule'>[] = [];
    for (const [file, patch] of ctx.patches) {
      if (!isSourceFile(file)) continue;
      const hits: Evidence[] = [];
      for (const line of patch.added) {
        const p = SUSPICIOUS.find((s) => s.re.test(line.text));
        if (p) hits.push({ kind: 'diff', file, line: line.line, detail: `${p.name}: ${line.text.trim().slice(0, 160)}` });
      }
      if (hits.length)
        out.push({
          severity: 'low',
          title: `Patterns worth a look in ${file}`,
          params: { file, patterns: hits.map((h) => h.detail.split(':')[0]).filter((v, i, a) => a.indexOf(v) === i).join(', ') },
          description: hits.map((h) => h.detail.split(':')[0]).filter((v, i, a) => a.indexOf(v) === i).join(', ') + ' added.',
          files: [file],
          evidence: hits.slice(0, MAX_EVIDENCE),
        });
    }
    return out;
  },
};

const CONFIG_FILE =
  /(^|\/)(tsconfig(\.[\w-]+)?\.json|jsconfig\.json|(vite|vitest|webpack|rollup|esbuild|babel|jest|playwright|next|nuxt|svelte|astro|tailwind|postcss)\.config\.[cm]?[jt]s|\.babelrc|\.eslintrc(\.\w+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(\.\w+)?|Dockerfile|docker-compose\.ya?ml|\.github\/workflows\/.+\.ya?ml|\.gitlab-ci\.yml|\.nvmrc)$/;

const configChanged: ProtectionRule = {
  id: 'config.changed',
  evaluate(ctx) {
    const files = ctx.changes.filter((c) => CONFIG_FILE.test(c.path));
    if (!files.length) return [];
    return [
      {
        severity: 'medium',
        title: `Build/tooling configuration changed (${files.length})`,
        params: { count: files.length },
        description: 'Configuration changes affect how the whole project builds, tests or deploys, not just the files touched.',
        files: files.map((f) => f.path),
        evidence: files.map((f) => ({ kind: 'file' as const, file: f.path, detail: `${f.status} +${f.additions} −${f.deletions}` })),
      },
    ];
  },
};

const HOTSPOT_THRESHOLD = 10;

const hotspot: ProtectionRule = {
  id: 'impact.hotspot',
  evaluate(ctx) {
    return [...ctx.dependentCounts.entries()]
      .filter(([file, n]) => n >= HOTSPOT_THRESHOLD && !ctx.removedPaths.has(file))
      .map(([file, n]) => ({
        severity: 'medium' as Severity,
        title: `High fan-in file changed: ${file}`,
        params: { file, count: n },
        description: `${n} file(s) depend on ${file} directly or transitively. Small changes here propagate widely.`,
        files: [file],
        evidence: listEvidence(ctx.directDependents.get(file) ?? [], (d) => ({
          kind: 'dependency' as const,
          file: d,
          detail: `${d} imports ${file}`,
        })),
      }));
  },
};

const LARGE_CHANGE = 300;

const largeChange: ProtectionRule = {
  id: 'change.large',
  evaluate(ctx) {
    return ctx.changes
      .filter((c) => !c.binary && !LOCKFILE_NAMES.has(path.posix.basename(c.path)) && c.status !== 'added' && c.additions + c.deletions > LARGE_CHANGE)
      .map((c) => ({
        severity: 'low' as Severity,
        title: `Large change in ${c.path}`,
        params: { file: c.path, count: c.additions + c.deletions },
        description: `${c.additions + c.deletions} lines changed. Large rewrites are harder to review and more likely to include unintended edits.`,
        files: [c.path],
        evidence: [{ kind: 'file' as const, file: c.path, detail: `+${c.additions} −${c.deletions}` }],
      }));
  },
};

const testsMissing: ProtectionRule = {
  id: 'tests.missing',
  evaluate(ctx) {
    const src = ctx.changes.filter((c) => isSourceFile(c.path) && !isTestFile(c.path) && c.status !== 'deleted');
    const tests = ctx.changes.filter((c) => isTestFile(c.path));
    if (!src.length || tests.length) return [];
    return [
      {
        severity: 'info',
        title: 'Source changed without test changes',
        params: { count: src.length },
        description: `${src.length} source file(s) changed and no test file was added or modified.`,
        files: src.map((s) => s.path),
        evidence: listEvidence(src, (s) => ({ kind: 'file' as const, file: s.path, detail: s.status })),
      },
    ];
  },
};

const outOfScope: ProtectionRule = {
  id: 'scope.unrelated-change',
  evaluate(ctx) {
    const unrelated = (ctx.scope ?? []).filter((s) => s.verdict === 'unrelated');
    return unrelated.map((s) => ({
      severity: 'low' as Severity,
      title: `Possibly out of scope: ${s.file}`,
      params: { file: s.file },
      description: 'No term from the task intent appears in this file path or in the changed code, and it is not directly connected to any in-scope file. (Heuristic.)',
      files: [s.file],
      evidence: [{ kind: 'intent' as const, file: s.file, detail: 'no intent term matched; no dependency link to in-scope files' }],
    }));
  },
};

export const DEFAULT_RULES: ProtectionRule[] = [
  sensitiveFile,
  secretPattern,
  danglingImport,
  unresolvedImport,
  contractRemoved,
  contractChanged,
  installScripts,
  manifestDeps,
  lockfileOnly,
  configChanged,
  hotspot,
  largeChange,
  suspiciousPattern,
  outOfScope,
  testsMissing,
];

export function evaluateRisks(ctx: ProtectionContext, rules: ProtectionRule[] = DEFAULT_RULES): Risk[] {
  const risks: Risk[] = [];
  for (const rule of rules) {
    rule.evaluate(ctx).forEach((r, i) => risks.push({ id: `${rule.id}#${i + 1}`, rule: rule.id, ...r }));
  }
  return risks;
}
