import { ArrowRight, CircleCheck, Code2, FileText, GitCommitHorizontal, LoaderCircle, Network, Zap } from '../icons';
import { useEffect, useMemo, useState } from 'react';
import type { AnalysisReport, ChangeSession, ReviewDecision } from '../api';
import { baseName, dirName, relativeTime, shortSha, STATUS_TITLE } from '../format';
import { AnalysisPanel } from './AnalysisPanel';
import { byRecency, worstRiskFor } from './ChangedFiles';
import { SeverityIcon } from './common';
import { DecisionBar } from './DecisionBar';
import { ImpactMap, type MapSelection } from './ImpactMap';
import { SplitDiff } from './SplitDiff';
import { plural, t } from '../i18n';

export function sourceLabel(source: string | undefined): string | undefined {
  if (!source) return undefined;
  if (source === 'ui') return t('you, via the interface');
  if (source === 'cli') return 'CLI';
  if (source.startsWith('mcp')) return source === 'mcp' ? t('AI agent (MCP)') : t('AI ({agent})', { agent: source.slice(4) });
  return source;
}

type Tab = 'map' | 'files' | 'diff';

interface Props {
  report: AnalysisReport;
  session: ChangeSession | undefined;
  base: string | null;
  decisions: ReviewDecision[];
  analyzing: boolean;
  onOpenFile(file: string, line?: number): void;
  onOpenRisks(): void;
  onOpenChanges(): void;
  onDeclareIntent(request: string): Promise<void>;
  onDecide(decision: 'approved' | 'rejected', note: string): Promise<void>;
}

export function Monitor({ report, session, base, decisions, analyzing, onOpenFile, onOpenRisks, onOpenChanges, onDeclareIntent, onDecide }: Props) {
  const ordered = useMemo(() => byRecency(report.changes), [report.changes]);
  const [diffFile, setDiffFile] = useState<string | undefined>(ordered[0]?.path);
  const [selection, setSelection] = useState<MapSelection>();
  const [tab, setTab] = useState<Tab>('map');

  // Keep the selection valid as the working tree changes.
  useEffect(() => {
    if (!diffFile || !report.changes.some((c) => c.path === diffFile)) setDiffFile(ordered[0]?.path);
    if (selection?.kind === 'node' && !report.graph?.nodes.some((n) => n.path === selection.path)) setSelection(undefined);
  }, [report.generatedAt]);

  const s = report.summary;
  const latest = ordered[0];
  const diffChange = report.changes.find((c) => c.path === diffFile);
  const source = sourceLabel(session?.intent?.source ?? report.intent?.source);
  const decision = decisions.find((d) => d.fingerprint === report.fingerprint && (session ? d.sessionId === session.id : !d.sessionId));

  const select = (sel: MapSelection) => {
    setSelection(sel);
    if (sel?.kind === 'node' && report.changes.some((c) => c.path === sel.path)) setDiffFile(sel.path);
  };
  const showFile = (path: string) => {
    setDiffFile(path);
    if (report.graph?.nodes.some((n) => n.path === path)) setSelection({ kind: 'node', path });
  };
  const showDiff = (path: string) => {
    if (report.changes.some((c) => c.path === path)) {
      setDiffFile(path);
      setTab('diff');
    } else onOpenFile(path);
  };

  const status = (
    <span className={`an-status${analyzing ? ' busy' : ''}`}>
      {analyzing ? <LoaderCircle size={14} className="spin" /> : <CircleCheck size={14} />}
      {analyzing ? t('Analysing…') : `${t('Analysed {when}', { when: relativeTime(report.generatedAt) })} · ${report.durationMs} ms`}
    </span>
  );

  if (!s.filesChanged) {
    return (
      <div className="mon mon-clean">
        <section className="activity">
          <span className="activity-ic ok">
            <CircleCheck size={20} />
          </span>
          <div className="activity-text">
            <h2>{t('No changes since the last commit')}</h2>
            <p>
              <GitCommitHorizontal size={13} /> {t('Base')} <span className="mono">{shortSha(base)}</span> · {t('any saved file shows up here within seconds.')}
            </p>
          </div>
          {status}
        </section>
      </div>
    );
  }

  const fileList = (compact: boolean) => (
    <ul className={`mf${compact ? ' compact' : ''}`}>
      {(compact ? ordered.slice(0, 6) : ordered).map((c) => {
        const risk = worstRiskFor(report, c.path);
        const out = report.scope?.find((x) => x.file === c.path)?.verdict === 'unrelated';
        return (
          <li key={c.path}>
            <button type="button" className={`mf-row${c.path === diffFile ? ' active' : ''}`} onClick={() => showFile(c.path)} title={c.path}>
              <FileText size={15} className={`mf-ic st-${c.status}`} />
              <span className="mf-name">
                <span className="mf-base">{compact ? c.path : baseName(c.path)}</span>
                {compact ? null : (
                  <span className="mf-dir">
                    {dirName(c.path) || '/'} · {STATUS_TITLE()[c.status]}
                    {c.modifiedAt ? ` · ${relativeTime(c.modifiedAt)}` : ''}
                  </span>
                )}
              </span>
              {out ? <span className="chip chip-warn">{t('out of scope')}</span> : null}
              {risk ? <SeverityIcon severity={risk.severity} size={14} /> : null}
              <span className="mf-stat tnum">
                {c.binary ? (
                  <span className="t3">{t('bin')}</span>
                ) : (
                  <>
                    <span className="add">+{c.additions}</span>
                    <span className="del">−{c.deletions}</span>
                  </>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  const tabBtn = (id: Tab, icon: React.ReactNode, label: string, n?: number) => (
    <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
      {icon} {label}
      {n !== undefined ? <span className="ptab-n tnum">{n}</span> : null}
    </button>
  );

  return (
    <div className="mon">
      <div className="mon-center">
        <section className="activity">
          <span className="activity-ic">
            <Zap size={20} />
          </span>
          <div className="activity-text">
            <h2>{latest?.modifiedAt && Date.now() - new Date(latest.modifiedAt).getTime() < 5 * 60_000 ? t('New change detected') : t('Changes in progress')}</h2>
            <p>
              {source ? <>{t('Source: {source}', { source })} · </> : null}
              {plural(s.filesChanged, '{n} file modified', '{n} files modified')}
              {latest ? (
                <>
                  {' '}
                  · {t('latest:')} <span className="mono">{baseName(latest.path)}</span>
                  {latest.modifiedAt ? ` ${relativeTime(latest.modifiedAt)}` : ''}
                </>
              ) : null}
            </p>
          </div>
          {status}
        </section>

        <section className="panel tabbed">
          <nav className="ptabs" role="tablist">
            {tabBtn('map', <Network size={15} />, t('Dependency map'))}
            {tabBtn('files', <FileText size={15} />, t('Changed files'), s.filesChanged)}
            {tabBtn('diff', <Code2 size={15} />, t('Main diff'))}
          </nav>
          <div className="ptab-body">
            {tab === 'map' ? (
              <ImpactMap report={report} selection={selection} onSelect={select} onOpenDiff={showDiff} />
            ) : tab === 'files' ? (
              <div className="ptab-scroll">{fileList(false)}</div>
            ) : diffChange ? (
              <SplitDiff change={diffChange} base={base} refreshKey={report.generatedAt} maxHeight={560} onOpen={() => onOpenFile(diffChange.path)} />
            ) : null}
          </div>
        </section>

        <section className="panel review-block">
          <div className="review-files">
            <header className="panel-head">
              <h3>
                <FileText size={15} /> {t('Changed files')} <span className="ptab-n tnum">{s.filesChanged}</span>
              </h3>
              <button type="button" className="link-btn" onClick={onOpenChanges}>
                {t('View all')} <ArrowRight size={13} />
              </button>
            </header>
            {fileList(false)}
          </div>
          <div className="review-diff">
            {diffChange ? <SplitDiff change={diffChange} base={base} refreshKey={report.generatedAt} maxHeight={520} onOpen={() => onOpenFile(diffChange.path)} /> : null}
          </div>
        </section>
      </div>

      <AnalysisPanel
        report={report}
        onOpenFile={onOpenFile}
        onOpenRisks={onOpenRisks}
        onSelectNode={(path) => {
          setTab('map');
          select({ kind: 'node', path });
        }}
        onDeclareIntent={onDeclareIntent}
        canDeclare={!session}
      />

      <DecisionBar report={report} decision={decision} onReview={onOpenChanges} onDecide={onDecide} />
    </div>
  );
}
