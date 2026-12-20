import { ChevronRight, ShieldCheck } from '../icons';
import { useState } from 'react';
import type { AnalysisReport, Severity as Sev } from '../api';
import { SEVERITIES, SEVERITY_LABEL } from '../format';
import { Empty, SeverityIcon } from './common';
import { perLocale, t } from '../i18n';
import { evidenceDetail, riskDescription, riskTitle } from '../risk-text';

const EVIDENCE_LABEL = perLocale<Record<string, string>>(() => ({
  diff: t('Diff'),
  dependency: t('Dependency'),
  contract: t('Contract'),
  manifest: t('Manifest'),
  intent: t('Request'),
  file: t('File'),
}));

export function Risks({ report, onOpenFile }: { report: AnalysisReport; onOpenFile(file: string, line?: number): void }) {
  const [filter, setFilter] = useState<Sev | 'all'>('all');
  const [open, setOpen] = useState<Set<string>>(() => new Set(report.risks[0] ? [report.risks[0].id] : []));
  const counts = report.summary.risksBySeverity;

  if (!report.risks.length) {
    return (
      <Empty icon={ShieldCheck} title={t('No risks found')}>
        {t('The protection rules found no problems in this analysis.')}
      </Empty>
    );
  }

  const visible = filter === 'all' ? report.risks : report.risks.filter((r) => r.severity === filter);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <div className="toolbar">
        <div className="segmented" role="group" aria-label={t('Filter by severity')}>
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            {t('All')} <span className="count">{report.risks.length}</span>
          </button>
          {SEVERITIES.filter((s) => counts[s]).map((s) => (
            <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(s)}>
              {SEVERITY_LABEL()[s]} <span className="count">{counts[s]}</span>
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(open.size ? new Set() : new Set(visible.map((r) => r.id)))}>
          {open.size ? t('Collapse all') : t('Expand all')}
        </button>
      </div>

      <div className="card">
        <ul className="list">
          {visible.map((r) => {
            const expanded = open.has(r.id);
            return (
              <li key={r.id}>
                <button type="button" className="risk-row" aria-expanded={expanded} onClick={() => toggle(r.id)}>
                  <ChevronRight size={15} className="chev" />
                  <SeverityIcon severity={r.severity} />
                  <span className="title">{riskTitle(r)}</span>
                  <span className="rule">{r.rule}</span>
                </button>
                {expanded ? (
                  <div className="risk-detail">
                    <p>{riskDescription(r)}</p>
                    {r.evidence.length ? (
                      <div className="evidence">
                        {r.evidence.map((e, i) => (
                          <div key={i} className="ev">
                            <span className="kind">{EVIDENCE_LABEL()[e.kind] ?? e.kind}</span>
                            {e.file ? (
                              <button type="button" className="loc" onClick={() => onOpenFile(e.file!, e.line)} disabled={!report.changes.some((c) => c.path === e.file)}>
                                {e.file}
                                {e.line ? `:${e.line}` : ''}
                              </button>
                            ) : (
                              <span />
                            )}
                            <code>{evidenceDetail(e)}</code>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
