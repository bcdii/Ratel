import type { AnalysisReport, ChangedFile, Risk, Severity } from './types.js';
import { SEVERITY_ORDER } from './util.js';

const STATUS_LABEL: Record<string, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
};

function fileLabel(c: ChangedFile): string {
  return c.oldPath ? `${c.oldPath} → ${c.path}` : c.path;
}

function severityCounts(report: AnalysisReport): string {
  const parts = [...SEVERITY_ORDER]
    .reverse()
    .filter((s) => report.summary.risksBySeverity[s] > 0)
    .map((s) => `${report.summary.risksBySeverity[s]} ${s}`);
  return parts.length ? parts.join(', ') : 'none';
}

// ───────────────────────────── Markdown ─────────────────────────────

function mdEscape(s: string): string {
  return s.replace(/\|/g, '\\|');
}

export function toMarkdown(report: AnalysisReport): string {
  const s = report.summary;
  const out: string[] = [];
  out.push(`# Ratel report — ${report.project.name}`);
  out.push('');
  out.push(
    `Generated ${report.generatedAt} · branch \`${report.project.branch ?? 'detached'}\` · base \`${report.base?.slice(0, 10) ?? '(no commits)'}\``,
  );
  if (report.intent) {
    out.push('');
    out.push(`> **Intent:** ${report.intent.request.split('\n').join('\n> ')}`);
  }
  out.push('');
  out.push('## Summary');
  out.push('');
  out.push(`| | |`);
  out.push(`|---|---|`);
  out.push(`| Files changed | ${s.filesChanged} (+${s.additions} −${s.deletions}) |`);
  out.push(`| Contract changes | ${s.contractChanges} |`);
  out.push(`| Impacted files | ${s.directlyImpacted} direct, ${s.transitivelyImpacted} transitive |`);
  out.push(`| Risks | ${severityCounts(report)} |`);
  out.push(`| Highest severity | ${s.highestSeverity ?? '—'} |`);

  if (report.risks.length) {
    out.push('');
    out.push('## Risks');
    for (const r of report.risks) {
      out.push('');
      out.push(`### [${r.severity.toUpperCase()}] ${r.title}`);
      out.push('');
      out.push(r.description);
      out.push('');
      out.push(`<sub>rule: \`${r.rule}\`</sub>`);
      if (r.evidence.length) {
        out.push('');
        for (const e of r.evidence) {
          const loc = e.file ? `\`${e.file}${e.line ? `:${e.line}` : ''}\` ` : '';
          out.push(`- ${loc}${e.detail.includes('`') ? e.detail : `\`${e.detail}\``}`);
        }
      }
    }
  }

  out.push('');
  out.push('## Changed files');
  out.push('');
  out.push('| | File | +/− | Scope |');
  out.push('|---|---|---|---|');
  const scope = new Map(report.scope?.map((x) => [x.file, x]));
  for (const c of report.changes) {
    const sc = scope.get(c.path);
    const scopeLabel = sc ? `${sc.verdict}${sc.matchedTerms.length ? ` (${sc.matchedTerms.join(', ')})` : ''}${sc.relatedTo ? ` ↔ ${sc.relatedTo}` : ''}` : '';
    out.push(`| ${STATUS_LABEL[c.status] ?? '?'} | ${mdEscape(fileLabel(c))} | ${c.binary ? 'binary' : `+${c.additions} −${c.deletions}`} | ${mdEscape(scopeLabel)} |`);
  }

  if (report.contracts.length) {
    out.push('');
    out.push('## Contract changes');
    out.push('');
    out.push('| File | Symbol | Change | Before | After |');
    out.push('|---|---|---|---|---|');
    for (const c of report.contracts) {
      out.push(
        `| ${c.file} | \`${c.symbol}\` | ${c.change} | ${c.before ? `\`${mdEscape(c.before)}\`` : ''} | ${c.after ? `\`${mdEscape(c.after)}\`` : ''} |`,
      );
    }
  }

  if (report.impact.direct.length || report.impact.transitive.length) {
    out.push('');
    out.push('## Impacted files');
    out.push('');
    for (const f of [...report.impact.direct, ...report.impact.transitive]) {
      out.push(`- \`${f.path}\` (distance ${f.distance}) — via ${f.via.map((v) => `\`${v}\``).join(' → ')}`);
    }
  }

  if (report.manifests.length) {
    out.push('');
    out.push('## Manifest changes');
    out.push('');
    for (const m of report.manifests) {
      const detail = m.change === 'added' ? `+ ${m.after}` : m.change === 'removed' ? `− ${m.before}` : `${m.before} → ${m.after}`;
      out.push(`- \`${m.file}\` ${m.section}.**${m.name}**: ${detail}`);
    }
  }

  out.push('');
  out.push(`<sub>Ratel · analysis took ${report.durationMs} ms · deterministic analysis, heuristics are labelled as such</sub>`);
  out.push('');
  return out.join('\n');
}

// ───────────────────────────── Terminal ─────────────────────────────

export interface TextOptions {
  color?: boolean;
  /** Max risks to print in full. Default: all. */
  maxRisks?: number;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

export type Painter = (style: keyof typeof ANSI, text: string) => string;

export function painter(color: boolean): Painter {
  return (style, text) => (color ? `${ANSI[style]}${text}${ANSI.reset}` : text);
}

const SEVERITY_STYLE: Record<Severity, keyof typeof ANSI> = {
  critical: 'magenta',
  high: 'red',
  medium: 'yellow',
  low: 'blue',
  info: 'gray',
};

export function severityBadge(s: Severity, paint: Painter): string {
  return paint(SEVERITY_STYLE[s], s.toUpperCase().padEnd(8));
}

function riskText(r: Risk, paint: Painter): string[] {
  const lines = [`  ${severityBadge(r.severity, paint)} ${paint('bold', r.title)}`, `           ${paint('dim', r.description)}`];
  for (const e of r.evidence) {
    const loc = e.file ? `${e.file}${e.line ? `:${e.line}` : ''}  ` : '';
    lines.push(`           ${paint('gray', '›')} ${paint('cyan', loc)}${e.detail}`);
  }
  return lines;
}

export function toText(report: AnalysisReport, options: TextOptions = {}): string {
  const paint = painter(options.color ?? false);
  const s = report.summary;
  const out: string[] = [];
  out.push(
    `${paint('bold', 'Ratel')} ${report.project.name} ${paint('gray', `· ${report.project.branch ?? 'detached'} · base ${report.base?.slice(0, 8) ?? '(no commits)'}`)}`,
  );
  if (report.intent) out.push(`${paint('gray', 'intent:')} ${report.intent.request}`);
  out.push('');

  if (!s.filesChanged) {
    out.push(paint('green', '  No changes.'));
    return out.join('\n');
  }

  out.push(
    `  ${paint('bold', String(s.filesChanged))} files changed ${paint('green', `+${s.additions}`)} ${paint('red', `−${s.deletions}`)}` +
      `   ${paint('bold', String(s.contractChanges))} contract changes` +
      `   ${paint('bold', String(s.directlyImpacted))} direct / ${paint('bold', String(s.transitivelyImpacted))} transitive impacted`,
  );
  out.push(`  risks: ${severityCounts(report)}`);
  out.push('');

  out.push(paint('bold', 'Changes'));
  const scope = new Map(report.scope?.map((x) => [x.file, x]));
  for (const c of report.changes) {
    const sc = scope.get(c.path);
    const scopeTag = sc && sc.verdict !== 'in-scope' ? paint(sc.verdict === 'unrelated' ? 'yellow' : 'gray', ` [${sc.verdict}]`) : '';
    const stats = c.binary ? 'binary' : `${paint('green', `+${c.additions}`)} ${paint('red', `−${c.deletions}`)}`;
    out.push(`  ${paint('cyan', STATUS_LABEL[c.status] ?? '?')} ${fileLabel(c)} ${paint('gray', '')}${stats}${scopeTag}`);
  }

  if (report.impact.direct.length || report.impact.transitive.length) {
    out.push('');
    out.push(paint('bold', 'Impacted'));
    for (const f of report.impact.direct) out.push(`  ${paint('yellow', '●')} ${f.path} ${paint('gray', `← ${f.via.at(-2)}`)}`);
    for (const f of report.impact.transitive.slice(0, 30))
      out.push(`  ${paint('gray', '○')} ${f.path} ${paint('gray', `(${f.distance}) ${f.via.join(' → ')}`)}`);
    if (report.impact.transitive.length > 30) out.push(paint('gray', `  … ${report.impact.transitive.length - 30} more`));
  }

  if (report.risks.length) {
    out.push('');
    out.push(paint('bold', 'Risks'));
    const shown = report.risks.slice(0, options.maxRisks ?? report.risks.length);
    for (const r of shown) out.push(...riskText(r, paint), '');
    if (shown.length < report.risks.length) out.push(paint('gray', `  … ${report.risks.length - shown.length} more risks`));
  }

  out.push(paint('gray', `analysis took ${report.durationMs} ms`));
  return out.join('\n');
}

export function toJSON(report: AnalysisReport): string {
  return JSON.stringify(report, null, 2);
}
