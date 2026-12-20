import { ArrowRight, CircleCheck, CircleDashed, CircleX, FlaskConical, MessageSquareQuote, ShieldCheck, Target, TriangleExclamationPoint } from '../icons';
import { useState } from 'react';
import type { AnalysisReport } from '../api';
import { baseName } from '../format';
import { SeverityIcon } from './common';
import { plural, t, tr } from '../i18n';
import { riskDescription, riskTitle } from '../risk-text';

interface Props {
  report: AnalysisReport;
  onOpenFile(file: string, line?: number): void;
  onOpenRisks(): void;
  onSelectNode(path: string): void;
  /** Starts a session with this request (comparison needs a declared request). */
  onDeclareIntent(request: string): Promise<void>;
  canDeclare: boolean;
}

/** Right-hand panel: request vs. result, risks and what the change can reach. */
export function AnalysisPanel(props: Props) {
  return (
    <aside className="ap">
      <RequestCard {...props} />
      <RisksCard {...props} />
      <ImpactCard {...props} />
    </aside>
  );
}

function RequestCard({ report, onOpenFile, onDeclareIntent, canDeclare }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const scope = report.scope ?? [];
  const done = scope.filter((s) => s.verdict === 'in-scope' || s.verdict === 'related');
  const outside = scope.filter((s) => s.verdict === 'unrelated');
  const unknown = scope.filter((s) => s.verdict === 'undetermined');
  const terms = new Set(scope.flatMap((s) => s.matchedTerms.map((t) => t.toLowerCase())));
  const goals = report.intent?.goals ?? [];

  async function submit() {
    if (!text.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await onDeclareIntent(text.trim());
      setText('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ap-card">
      <header className="ap-head">
        <ShieldCheck size={16} />
        <h2>{t('Analysis summary')}</h2>
      </header>
      <Verdict report={report} />

      {report.intent ? (
        <>
          <div className="ap-block">
            <div className="ap-label">
              <MessageSquareQuote size={13} /> {t('What was requested?')}
            </div>
            <blockquote className="ap-quote">{report.intent.request}</blockquote>
          </div>

          <div className="ap-block">
            <div className="ap-label">
              <CircleCheck size={13} /> {t('What was implemented?')}
            </div>
            {done.length ? (
              <ul className="ap-files">
                {done.map((s) => (
                  <li key={s.file}>
                    <button type="button" onClick={() => onOpenFile(s.file)}>
                      <span className="mono">{baseName(s.file)}</span>
                      {s.matchedTerms.length ? <span className="t3 xs">{s.matchedTerms.slice(0, 3).join(', ')}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ap-muted">{t('No change related to the request so far.')}</p>
            )}
          </div>

          {goals.length ? (
            <div className="ap-block">
              <div className="ap-label">
                <Target size={13} /> {t('Goals')}
              </div>
              <ul className="ap-goals">
                {goals.map((g) => {
                  const touched = [...terms].some((t) => g.toLowerCase().includes(t));
                  return (
                    <li key={g} className={touched ? 'touched' : ''}>
                      {touched ? <CircleCheck size={14} /> : <CircleDashed size={14} />}
                      <span>
                        {g}
                        <span className="t3 xs"> · {touched ? t('has related changes') : t('no related change')}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          <div className={`ap-block${outside.length ? ' ap-warn' : ''}`}>
            <div className="ap-label">
              <TriangleExclamationPoint size={13} /> {t('Out of scope')}
            </div>
            {outside.length ? (
              <ul className="ap-files">
                {outside.map((s) => (
                  <li key={s.file}>
                    <button type="button" onClick={() => onOpenFile(s.file)}>
                      <span className="mono">{baseName(s.file)}</span>
                      <span className="t3 xs">{t('unrelated to the request')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ap-muted">{t('Nothing out of scope.')}</p>
            )}
            {unknown.length ? <p className="ap-muted xs">{plural(unknown.length, '{n} file could not be assessed (e.g. binaries, configuration).', '{n} files could not be assessed (e.g. binaries, configuration).')}</p> : null}
          </div>
          <p className="ap-foot">{t('The comparison uses terms from the request and links in the code. It points out divergences; it does not measure how much of the request was done.')}</p>
        </>
      ) : (
        <div className="ap-block">
          <p className="ap-muted">
            {t('No request linked. Describe what the AI was asked to do to compare it with what actually changed and flag anything out of scope.')}
          </p>
          {canDeclare ? (
            <form
              className="ap-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t('e.g. Add session validation to login')}
                rows={3}
                onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && void submit()}
              />
              {error ? <div className="banner error">{error}</div> : null}
              <button type="submit" className="btn btn-primary btn-sm" disabled={!text.trim() || busy}>
                {busy ? t('Starting…') : t('Compare with this request')}
              </button>
            </form>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** One-line verdict derived only from facts the analysis found. */
function Verdict({ report }: { report: AnalysisReport }) {
  const broken = report.graph?.nodes.some((n) => n.state === 'broken');
  const high = report.risks.some((r) => r.severity === 'high' || r.severity === 'critical');
  const attention = report.graph?.nodes.some((n) => n.state === 'attention') || report.risks.some((r) => r.severity === 'medium');
  const outside = report.scope?.some((s) => s.verdict === 'unrelated');
  const [tone, title, sub] = broken || high
    ? (['bad', t('Breakage or high risk found'), broken ? t('A dependent uses something that was removed or changed.') : t('The changes include a high-severity risk.')] as const)
    : attention || outside
      ? (['warn', t('Review before approving'), outside ? t('A change is unrelated to the request.') : t('Dependent code may be affected.')] as const)
      : (['ok', t('Change looks as expected'), t('No breakage or relevant risk found.')] as const);
  return (
    <div className={`ap-verdict ${tone}`}>
      {tone === 'ok' ? <CircleCheck size={18} /> : tone === 'warn' ? <TriangleExclamationPoint size={18} /> : <CircleX size={18} />}
      <div>
        <strong>{title}</strong>
        <span>{sub}</span>
      </div>
    </div>
  );
}

function RisksCard({ report, onOpenFile, onOpenRisks }: Props) {
  const risks = report.risks.filter((r) => r.severity !== 'info');
  return (
    <section className="ap-card">
      <header className="ap-head">
        <TriangleExclamationPoint size={16} />
        <h2>{t('Risks found')}</h2>
        {risks.length ? <span className="ap-count">{risks.length}</span> : null}
      </header>
      {risks.length ? (
        <ul className="ap-risks">
          {risks.slice(0, 5).map((r) => {
            const ev = r.evidence.find((e) => e.file && e.line) ?? r.evidence.find((e) => e.file);
            return (
              <li key={r.id}>
                <SeverityIcon severity={r.severity} size={15} />
                <div className="ap-risk-body">
                  <div className="ap-risk-title">{riskTitle(r)}</div>
                  <div className="ap-risk-desc">{riskDescription(r)}</div>
                  {ev?.file ? (
                    <button type="button" className="ap-link" onClick={() => onOpenFile(ev.file!, ev.line)}>
                      {t('View evidence')} <span className="mono">{baseName(ev.file)}{ev.line ? `:${ev.line}` : ''}</span>
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ap-ok">
          <CircleCheck size={15} /> {t('No relevant risks.')}
        </p>
      )}
      {risks.length > 5 ? (
        <button type="button" className="ap-more" onClick={onOpenRisks}>
          {t('View all {n} risks', { n: risks.length })} <ArrowRight size={13} />
        </button>
      ) : null}
    </section>
  );
}

function ImpactCard({ report, onSelectNode }: Props) {
  const g = report.graph;
  const dependents = g?.nodes.filter((n) => n.role === 'dependent') ?? [];
  const broken = dependents.filter((n) => n.state === 'broken');
  const attention = dependents.filter((n) => n.state === 'attention');
  const ok = dependents.filter((n) => n.state === 'ok');
  const tests = dependents.filter((n) => n.isTest);
  const missingTests = report.risks.some((r) => r.rule === 'tests.missing');
  const related = g?.nodes.filter((n) => n.role !== 'changed' && !n.isTest).length ?? 0;
  const highest = broken.length ? 'bad' : attention.length ? 'warn' : 'ok';

  const why = (p: string) => {
    const e = g?.edges.find((x) => x.from === p && (x.affected?.length || x.targetDeleted));
    if (!e) return '';
    if (e.targetDeleted) return t('imports {file}, which was deleted', { file: baseName(e.to) });
    return t('uses {symbols} from {file}', { symbols: e.affected!.map((a) => a.symbol).join(', '), file: baseName(e.to) });
  };

  return (
    <section className="ap-card">
      <header className="ap-head">
        <ShieldCheck size={16} />
        <h2>{t('System impact')}</h2>
        <span className={`ap-tone ${highest}`}>{highest === 'bad' ? t('Likely breakage') : highest === 'warn' ? t('Attention') : t('Low')}</span>
      </header>
      <div className="ap-nums">
        <div>
          <strong className="tnum">{related}</strong>
          <span>{related === 1 ? t('related module') : t('related modules')}</span>
        </div>
        <div className={broken.length + attention.length ? 'warn' : ''}>
          <strong className="tnum">{broken.length + attention.length}</strong>
          <span>{broken.length + attention.length === 1 ? t('possible regression') : t('possible regressions')}</span>
        </div>
        <div>
          <strong className="tnum">{tests.length}</strong>
          <span>{tests.length === 1 ? t('related test') : t('related tests')}</span>
        </div>
      </div>
      <ul className="ap-impact">
        {broken.map((n) => (
          <li key={n.path} className="bad">
            <CircleX size={15} />
            <button type="button" onClick={() => onSelectNode(n.path)}>
              {tr('{file} may break: {why}', { file: <strong>{baseName(n.path)}</strong>, why: why(n.path) })}
            </button>
          </li>
        ))}
        {attention.slice(0, 4).map((n) => (
          <li key={n.path} className="warn">
            <TriangleExclamationPoint size={15} />
            <button type="button" onClick={() => onSelectNode(n.path)}>
              {tr('{file} {why}, whose signature changed', { file: <strong>{baseName(n.path)}</strong>, why: why(n.path) })}
            </button>
          </li>
        ))}
        {attention.length > 4 ? <li className="warn t2">{t('+{n} more files need attention', { n: attention.length - 4 })}</li> : null}
        {ok.length ? (
          <li className="ok">
            <CircleCheck size={15} />
            <span>{plural(ok.length, '{n} dependent uses nothing whose contract changed', '{n} dependents use nothing whose contract changed')}</span>
          </li>
        ) : null}
        {!dependents.length ? (
          <li className="ok">
            <CircleCheck size={15} />
            <span>{t('No file depends on the changes')}</span>
          </li>
        ) : null}
        {tests.length ? (
          <li className="neutral">
            <FlaskConical size={15} />
            <span>{plural(tests.length, '{n} test covers affected code', '{n} tests cover affected code')}</span>
          </li>
        ) : missingTests ? (
          <li className="warn">
            <FlaskConical size={15} />
            <span>{t('No tests accompany the changes')}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
