import { ArrowRight } from '../icons';
import type { AnalysisReport, ChangedFile, Risk } from '../api';
import { baseName, dirName, relativeTime, STATUS_LABEL, STATUS_TITLE } from '../format';
import { SeverityIcon } from './common';
import { t } from '../i18n';

/** Most recently modified first; deleted files (no mtime) last, then by path. */
export function byRecency(changes: ChangedFile[]): ChangedFile[] {
  return [...changes].sort((a, b) => (b.modifiedAt ?? '').localeCompare(a.modifiedAt ?? '') || a.path.localeCompare(b.path));
}

export function worstRiskFor(report: AnalysisReport, file: string): Risk | undefined {
  return report.risks.find((r) => r.severity !== 'info' && (r.files[0] === file || r.evidence.some((e) => e.file === file && e.kind === 'diff')));
}

const RECENT_MS = 2 * 60 * 1000;

/**
 * Changed files, newest first, one clean line each: name, size of the change and when.
 * Signals appear only when something needs attention (a risk, or out of the task scope).
 */
export function ChangedFilesList({ report, onOpen, onOpenAll }: { report: AnalysisReport; onOpen(file: string): void; onOpenAll(): void }) {
  const scope = new Map(report.scope?.map((x) => [x.file, x]));
  const now = Date.now();
  const n = report.changes.length;
  return (
    <section className="card files-card">
      <header className="card-head">
        <h2>
          {t('Changed files')} <span className="count-inline">{n}</span>
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenAll}>
          {t('View diff')} <ArrowRight size={14} />
        </button>
      </header>
      <ul className="files-list">
        {byRecency(report.changes).map((c) => {
          const risk = worstRiskFor(report, c.path);
          const outOfScope = scope.get(c.path)?.verdict === 'unrelated';
          const recent = c.modifiedAt ? now - new Date(c.modifiedAt).getTime() < RECENT_MS : false;
          return (
            <li key={`${c.path}@${c.modifiedAt ?? ''}`} className={recent ? 'row-recent' : undefined}>
              <button type="button" className="file-line" onClick={() => onOpen(c.path)} title={`${STATUS_TITLE()[c.status]}: ${c.path}`}>
                <span className={`fl-status letter-${c.status}`}>{STATUS_LABEL[c.status]}</span>
                <span className="fl-name">
                  <span className="base">{baseName(c.path)}</span>
                  <span className="dir">{dirName(c.path)}</span>
                </span>
                <span className="fl-flags">
                  {outOfScope ? <span className="chip chip-warn">{t('out of scope')}</span> : null}
                  {risk && risk.severity !== 'low' ? <SeverityIcon severity={risk.severity} size={15} /> : null}
                </span>
                <span className="fl-lines">
                  {c.binary ? (
                    <span className="t3">{t('binary')}</span>
                  ) : (
                    <>
                      <span className="add">+{c.additions}</span> <span className="del">−{c.deletions}</span>
                    </>
                  )}
                </span>
                <span className="fl-time">{c.modifiedAt ? relativeTime(c.modifiedAt, now) : c.status === 'deleted' ? t('deleted') : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
