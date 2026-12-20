import { Check, CircleCheck, CircleX, Lightbulb, X } from '../icons';
import { useEffect, useState } from 'react';
import type { AnalysisReport, ReviewDecision } from '../api';
import { dateTime, SEVERITY_LABEL } from '../format';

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
    ? `${broken} file${broken === 1 ? '' : 's'} may break. Check the impact map before approving.`
    : serious
      ? 'There are high risks. Check the evidence before approving.'
      : 'Review the risk points before approving the change.';

  return (
    <>
      <footer className={`decision-bar${decision ? ` decided ${decision.decision}` : ''}`}>
        {decision ? (
          <div className="db-status">
            {decision.decision === 'approved' ? <CircleCheck size={17} /> : <CircleX size={17} />}
            <span>
              <strong>{decision.decision === 'approved' ? 'Approved' : 'Rejected'}</strong> by you on {dateTime(decision.at)}
              {decision.note ? <span className="t2"> · “{decision.note}”</span> : null}
              <span className="t3"> · any new edit requires another review</span>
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
            Reject
          </button>
          <button type="button" className="btn" onClick={onReview}>
            Review changes
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setAsking('approved')}>
            <Check size={15} /> Approve change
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
            <h2 id="decide-title">{approve ? 'Approve change' : 'Reject change'}</h2>
            <div className="desc">
              {s.filesChanged} file{s.filesChanged === 1 ? '' : 's'} · +{s.additions} −{s.deletions}
              {s.highestSeverity && s.highestSeverity !== 'info' ? ` · highest risk: ${SEVERITY_LABEL[s.highestSeverity].toLowerCase()}` : ' · no relevant risks'}
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onCancel} aria-label="Close" disabled={busy}>
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <p className="t2 sm" style={{ margin: 0 }}>
            {approve
              ? 'Records that you reviewed and accept these changes exactly as they are now. Nothing is committed: Ratel only stores the decision.'
              : 'Records that you rejected these changes. Files are not modified: to undo them, use git (for example, git restore).'}
          </p>
          <textarea className="input" rows={3} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
          {error ? <div className="banner error">{error}</div> : null}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button type="button" className={`btn ${approve ? 'btn-primary' : 'btn-danger'}`} onClick={() => void confirm()} disabled={busy}>
              {approve ? <Check size={15} /> : <X size={15} />}
              {busy ? 'Saving…' : approve ? 'Approve' : 'Reject'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
