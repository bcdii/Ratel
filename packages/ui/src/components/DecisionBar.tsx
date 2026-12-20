import { Check, CircleCheck, CircleX, Lightbulb, X } from '../icons';
import { useEffect, useState } from 'react';
import type { AnalysisReport, ReviewDecision } from '../api';
import { dateTime, SEVERITY_LABEL } from '../format';
import { plural, t, tr } from '../i18n';

interface Props {
  report: AnalysisReport;
  /** Decision already taken for exactly this change set, if any. */
  decision: ReviewDecision | undefined;
  onReview(): void;
  onDecide(decision: 'approved' | 'rejected', note: string): Promise<void>;
}

/** Approval is always an explicit act of the user, bound to the exact change set on screen. */
export function DecisionBar({ report, decision, onReview, onDecide }: Props) {
  const [asking, setAsking] = useState<'approved' | 'rejected'>();
  const s = report.summary;
  const serious = s.risksBySeverity.critical + s.risksBySeverity.high;
  const broken = report.graph?.nodes.filter((n) => n.state === 'broken').length ?? 0;

  const tip = broken
    ? plural(broken, '{n} file may break. Check the impact map before approving.', '{n} files may break. Check the impact map before approving.')
    : serious
      ? t('There are high risks. Check the evidence before approving.')
      : t('Review the risk points before approving the change.');

  return (
    <>
      <footer className={`decision-bar${decision ? ` decided ${decision.decision}` : ''}`}>
        {decision ? (
          <div className="db-status">
            {decision.decision === 'approved' ? <CircleCheck size={17} /> : <CircleX size={17} />}
            <span>
              {tr('{status} by you on {date}', {
                status: <strong>{decision.decision === 'approved' ? t('Approved') : t('Rejected')}</strong>,
                date: dateTime(decision.at),
              })}
              {decision.note ? <span className="t2"> · “{decision.note}”</span> : null}
              <span className="t3"> · {t('any new edit requires another review')}</span>
            </span>
          </div>
        ) : (
          <div className="db-status">
            <Lightbulb size={16} className="t3" />
            <span className="t2">{tip}</span>
          </div>
        )}
        <div className="db-actions">
          <button type="button" className="btn" onClick={() => setAsking('rejected')}>
            {t('Reject')}
          </button>
          <button type="button" className="btn" onClick={onReview}>
            {t('Review changes')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setAsking('approved')}>
            <Check size={15} /> {t('Approve change')}
          </button>
        </div>
      </footer>
      {asking ? <ConfirmDecision kind={asking} report={report} onCancel={() => setAsking(undefined)} onConfirm={(note) => onDecide(asking, note).then(() => setAsking(undefined))} /> : null}
    </>
  );
}

function ConfirmDecision({ kind, report, onCancel, onConfirm }: { kind: 'approved' | 'rejected'; report: AnalysisReport; onCancel(): void; onConfirm(note: string): Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const s = report.summary;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy]);

  async function confirm() {
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm(note.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const approve = kind === 'approved';
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="dialog dialog-sm" role="dialog" aria-modal="true" aria-labelledby="decide-title">
        <header className="dialog-head">
          <div>
            <h2 id="decide-title">{approve ? t('Approve change') : t('Reject change')}</h2>
            <div className="desc">
              {plural(s.filesChanged, '{n} file', '{n} files')} · +{s.additions} −{s.deletions}
              {s.highestSeverity && s.highestSeverity !== 'info' ? ` · ${t('highest risk: {severity}', { severity: SEVERITY_LABEL()[s.highestSeverity].toLowerCase() })}` : ` · ${t('no relevant risks')}`}
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onCancel} aria-label={t('Close')} disabled={busy}>
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <p className="t2 sm" style={{ margin: 0 }}>
            {approve
              ? t('Records that you reviewed and accept these changes exactly as they are now. Nothing is committed: Ratel only stores the decision.')
              : t('Records that you rejected these changes. Files are not modified: to undo them, use git (for example, git restore).')}
          </p>
          <textarea className="input" rows={3} placeholder={t('Note (optional)')} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
          {error ? <div className="banner error">{error}</div> : null}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              {t('Cancel')}
            </button>
            <button type="button" className={`btn ${approve ? 'btn-primary' : 'btn-danger'}`} onClick={() => void confirm()} disabled={busy}>
              {approve ? <Check size={15} /> : <X size={15} />}
              {busy ? t('Saving…') : approve ? t('Approve') : t('Reject')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
