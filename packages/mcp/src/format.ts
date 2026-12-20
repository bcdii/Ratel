import { severityRank, type AnalysisReport } from '@ratel-dev/core';

const MAX_RISKS = 15;
const MAX_EVIDENCE = 4;
const MAX_IMPACTED = 25;

/**
 * Compact plain-text report written for a coding agent: what changed,
 * what is affected, and which risks need action, with evidence.
 */
export function toAgentSummary(report: AnalysisReport): string {
  const s = report.summary;
  const out: string[] = [];

  if (s.filesChanged === 0) return 'No changes since the session base. Nothing to review.';

  out.push(
    `${s.filesChanged} file(s) changed (+${s.additions} −${s.deletions}); ${s.contractChanges} breaking-candidate contract change(s); ` +
      `${s.directlyImpacted} file(s) directly and ${s.transitivelyImpacted} transitively impacted. ` +
      `Highest risk: ${s.highestSeverity ?? 'none'}.`,
  );

  out.push('', 'CHANGED FILES');
  const scope = new Map(report.scope?.map((x) => [x.file, x]));
  for (const c of report.changes) {
    const sc = scope.get(c.path);
    const tag = sc ? ` [${sc.verdict}${sc.relatedTo ? ` via ${sc.relatedTo}` : ''}]` : '';
    out.push(`- ${c.status} ${c.oldPath ? `${c.oldPath} -> ` : ''}${c.path} (+${c.additions} −${c.deletions})${tag}`);
  }

  const impacted = [...report.impact.direct, ...report.impact.transitive];
  if (impacted.length) {
    out.push('', 'IMPACTED (not changed, but depend on changed files)');
    for (const f of impacted.slice(0, MAX_IMPACTED)) out.push(`- ${f.path} (distance ${f.distance}: ${f.via.join(' -> ')})`);
    if (impacted.length > MAX_IMPACTED) out.push(`- … ${impacted.length - MAX_IMPACTED} more`);
  }

  const relevant = report.risks.filter((r) => r.severity !== 'info');
  if (relevant.length) {
    out.push('', 'RISKS');
    for (const r of relevant.slice(0, MAX_RISKS)) {
      out.push(`- [${r.severity.toUpperCase()}] ${r.title} (${r.rule})`, `  ${r.description}`);
      for (const e of r.evidence.slice(0, MAX_EVIDENCE)) {
        out.push(`  evidence: ${e.file ? `${e.file}${e.line ? `:${e.line}` : ''} ` : ''}${e.detail}`);
      }
    }
    if (relevant.length > MAX_RISKS) out.push(`- … ${relevant.length - MAX_RISKS} more`);
  }
  const infos = report.risks.filter((r) => r.severity === 'info');
  if (infos.length) out.push('', `NOTES: ${infos.map((r) => r.title).join('; ')}`);

  const blocking = report.risks.filter((r) => severityRank(r.severity) >= severityRank('high'));
  out.push(
    '',
    blocking.length
      ? `ACTION: ${blocking.length} high/critical risk(s). Fix them, or explain to the user why they are intended, before reporting the task as done.`
      : relevant.length
        ? 'ACTION: review the risks above; mention any intended out-of-scope or contract change to the user.'
        : 'ACTION: no risks found.',
  );
  return out.join('\n');
}
