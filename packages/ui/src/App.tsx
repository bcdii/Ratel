import { ChevronDown, CircleX, LoaderCircle, RefreshCw, TriangleExclamationPoint, X } from './icons';
import { useCallback, useEffect, useState } from 'react';
import { api, useServerEvents, type AnalysisReport, type ChangeSession, type ProjectSummary, type ReviewDecision, type SessionListItem } from './api';
import { ArchitectureView } from './components/ArchitectureView';
import { Empty } from './components/common';
import { Dependencies } from './components/Dependencies';
import { DiffView } from './components/DiffView';
import { HistoryView } from './components/HistoryView';
import { displayName, ImpactMap, STATE_LABEL, type MapSelection } from './components/ImpactMap';
import { Monitor } from './components/Monitor';
import { OpenProject } from './components/OpenProject';
import { Risks } from './components/Risks';
import { Settings } from './components/Settings';
import { Sidebar, type Selection, type View } from './components/Sidebar';
import { Welcome } from './components/Welcome';
import { useTheme } from './theme';
import { relativeTime } from './format';
import { perLocale, t, useLocale } from './i18n';

const TITLES = perLocale<Record<View, string>>(() => ({
  monitor: t('Monitor'),
  map: t('Impact map'),
  architecture: t('Architecture'),
  changes: t('Changes'),
  risks: t('Risks'),
  history: t('History'),
  settings: t('Settings'),
}));

export function App() {
  useLocale(); // the whole interface re-renders when the language changes
  const [theme, setTheme] = useTheme();
  /** undefined while loading, null when no project has been chosen yet. */
  const [project, setProject] = useState<ProjectSummary | null>();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [decisions, setDecisions] = useState<ReviewDecision[]>([]);
  const [selected, setSelected] = useState<Selection>({ kind: 'live' });
  const [live, setLive] = useState<AnalysisReport>();
  const [session, setSession] = useState<ChangeSession>();
  const [view, setView] = useState<View>('monitor');
  const [focus, setFocus] = useState<{ file: string; line?: number }>();
  const [mapSelection, setMapSelection] = useState<MapSelection>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const [openingProject, setOpeningProject] = useState(false);

  const handle = (p: Promise<unknown>) => p.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  const loadSessions = useCallback(() => handle(api.sessions().then(setSessions)), []);
  const loadDecisions = useCallback(() => handle(api.decisions().then(setDecisions)), []);
  const loadLive = useCallback(() => handle(api.live().then((r) => (setLive(r), setError(undefined)))), []);
  const loadSession = useCallback((id: string) => handle(api.session(id).then((s) => (setSession(s), setError(undefined)))), []);

  const loadAll = useCallback(() => {
    void handle(
      api.project().then((p) => {
        setProject(p);
        if (!p) return; // nothing to analyse until a project is chosen
        void loadSessions();
        void loadDecisions();
        void loadLive();
      }),
    );
  }, []);

  useEffect(loadAll, []);

  /** Another project was opened (here or in another tab): start over on its working tree. */
  function onProjectChanged() {
    setSelected({ kind: 'live' });
    setSession(undefined);
    setLive(undefined);
    setFocus(undefined);
    setMapSelection(undefined);
    setView('monitor');
    setError(undefined);
    loadAll();
  }

  useEffect(() => {
    setFocus(undefined);
    setMapSelection(undefined);
    if (selected.kind === 'session') {
      setSession(undefined);
      setLoading(true);
      void loadSession(selected.id).finally(() => setLoading(false));
    } else setSession(undefined);
  }, [selected.kind === 'session' ? selected.id : 'live']);

  useEffect(() => {
    document.title = project ? `${project.name} · Ratel` : 'Ratel';
  }, [project?.name]);

  useServerEvents((event, data) => {
    if (event === 'project') return onProjectChanged();
    if (!project) return;
    if (event === 'worktree') {
      setAnalyzing(true);
      void loadLive().finally(() => setAnalyzing(false));
    }
    if (event === 'decisions') void loadDecisions();
    if (event === 'sessions' || event === 'session') {
      void loadSessions();
      if (selected.kind === 'session' && (!data.id || data.id === selected.id)) void loadSession(selected.id);
    }
  });

  const isLive = selected.kind === 'live';
  const report = isLive ? live : session?.latestReport;
  const base = isLive ? (live?.base ?? null) : (session?.base ?? null);

  const openFile = (file: string, line?: number) => {
    setFocus(line !== undefined ? { file, line } : { file });
    setView('changes');
  };

  async function startSession(intent: string) {
    const s = await api.startSession(intent);
    await loadSessions();
    setSelected({ kind: 'session', id: s.id });
  }

  async function stopSession() {
    if (selected.kind !== 'session') return;
    await handle(api.stopSession(selected.id));
    await loadSessions();
    await loadSession(selected.id);
  }

  async function decide(decision: 'approved' | 'rejected', note: string) {
    if (!report?.fingerprint) throw new Error(t('Re-run the analysis before deciding: this analysis does not identify the set of changes.'));
    await api.decide({ decision, fingerprint: report.fingerprint, ...(session ? { sessionId: session.id } : {}), ...(note ? { note } : {}) });
    await loadDecisions();
  }

  async function reanalyse() {
    setRefreshing(true);
    await loadLive();
    setRefreshing(false);
  }

  if (project === undefined) return <div className="boot" aria-busy="true" />;
  if (project === null) return <Welcome theme={theme} onTheme={setTheme} onOpened={onProjectChanged} error={error} />;

  const counts = {
    changes: report?.changes.length,
    map: report ? report.impact.direct.length + report.impact.transitive.length : undefined,
    risks: report?.risks.filter((r) => r.severity !== 'info').length,
  };

  const needsReport = view === 'monitor' || view === 'map' || view === 'architecture' || view === 'changes' || view === 'risks';
  let body;
  if (view === 'settings') body = <Settings project={project} theme={theme} onTheme={setTheme} />;
  else if (view === 'history')
    body = (
      <HistoryView
        sessions={sessions}
        selected={selected}
        session={session}
        decisions={decisions}
        onSelect={setSelected}
        onOpenMonitor={() => setView('monitor')}
        onStart={startSession}
        onStop={stopSession}
      />
    );
  // The architecture exists without any change: it does not wait for an analysis.
  else if (view === 'architecture') body = <ArchitectureView report={report} onOpenFile={openFile} />;
  else if (!report)
    body =
      loading || (isLive && !error) ? (
        <Empty icon={LoaderCircle} title={t('Analysing the project…')} />
      ) : (
        <Empty icon={LoaderCircle} title={t('Waiting for changes')}>
          {t("The session's first analysis appears as soon as a file changes.")}
        </Empty>
      );
  else if (view === 'monitor')
    body = (
      <Monitor
        report={report}
        session={session}
        base={base}
        decisions={decisions}
        analyzing={analyzing || refreshing}
        onOpenFile={openFile}
        onOpenRisks={() => setView('risks')}
        onOpenChanges={() => setView('changes')}
        onDeclareIntent={startSession}
        onDecide={decide}
      />
    );
  else if (view === 'map') {
    const review = (report.graph?.nodes ?? []).filter((n) => n.state === 'broken' || n.state === 'attention').sort((a, b) => (a.state === b.state ? a.path.localeCompare(b.path) : a.state === 'broken' ? -1 : 1));
    body = (
      <div className="mapview">
        <section className="panel mapview-main">
          <ImpactMap report={report} selection={mapSelection} onSelect={setMapSelection} onOpenDiff={openFile} large />
        </section>
        <aside className="panel mapview-side">
          <header className="panel-head">
            <h3>{t('Needs review')}</h3>
            <span className="t3 xs">{review.length}</span>
          </header>
          {review.length ? (
            <ul className="rv-list">
              {review.map((n) => (
                <li key={n.path}>
                  <button type="button" className={`rv-row s-${n.state}${mapSelection?.kind === 'node' && mapSelection.path === n.path ? ' active' : ''}`} onClick={() => setMapSelection({ kind: 'node', path: n.path })}>
                    {n.state === 'broken' ? <CircleX size={15} /> : <TriangleExclamationPoint size={15} />}
                    <span className="rv-name">
                      <span className="mono">{displayName(n)}</span>
                      <span className="t3 xs">{STATE_LABEL()[n.state]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mapview-hint">{t('No dependent uses anything whose contract changed. Click a card to see why it is linked to the change.')}</p>
          )}
          <p className="t3 xs mapview-tip">{t('Drag to pan · ⌘ + scroll to zoom · click a group to expand')}</p>
        </aside>
        <div className="mapview-list">
          <Dependencies report={report} onOpenFile={openFile} />
        </div>
      </div>
    );
  }
  else if (view === 'changes') body = <DiffView report={report} base={base} focus={focus} onFocus={(file) => setFocus({ file })} stale={!isLive && !!session?.endedAt} />;
  else body = <Risks report={report} onOpenFile={openFile} />;

  return (
    <div className="shell">
      <Sidebar
        project={project}
        view={view}
        sessions={sessions}
        selected={selected}
        counts={counts}
        onView={setView}
        onSelect={setSelected}
        onOpenProject={() => setOpeningProject(true)}
      />

      {openingProject ? (
        <OpenProject
          currentRoot={project.root}
          onClose={() => setOpeningProject(false)}
          onOpened={() => {
            setOpeningProject(false);
            onProjectChanged();
          }}
        />
      ) : null}

      <main className="workspace">
        <header className="topbar">
          <div className="tb-left">
            <button type="button" className="tb-project" onClick={() => setOpeningProject(true)} title={project.root}>
              <span className="live-dot" />
              <span className="t2">{t('Project:')}</span> <strong>{project.name}</strong>
              <ChevronDown size={14} />
            </button>
            {live?.changes.length ? (
              <span className="tb-last">
                <span className="tb-sep" />
                {t('Last change:')}{' '}
                <strong>
                  {(() => {
                    const t = live.changes.map((c) => (c.modifiedAt ? Date.parse(c.modifiedAt) : 0)).reduce((a, b) => Math.max(a, b), 0);
                    return t ? relativeTime(new Date(t).toISOString()) : '—';
                  })()}
                </strong>
              </span>
            ) : null}
          </div>
          <div className="tb-right">
            {!isLive && session ? (
              <span className="tb-target" title={session.intent?.request}>
                {t('Session:')} <strong>{session.intent?.request || t('no request')}</strong>
                <button type="button" onClick={() => setSelected({ kind: 'live' })} aria-label={t('Back to working tree')} title={t('Back to working tree')}>
                  <X size={13} />
                </button>
              </span>
            ) : (
              <span className="tb-target muted">{t('Working tree')}</span>
            )}
            {isLive && needsReport ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void reanalyse()} disabled={refreshing} title={t('Re-analyse now')}>
                <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
                {t('Re-analyse')}
              </button>
            ) : null}
          </div>
        </header>

        <div className={`view view-${view}`}>
          {view !== 'monitor' ? <h1 className="view-title">{TITLES()[view]}</h1> : null}
          {error ? (
            <div className="banner error">
              <TriangleExclamationPoint size={16} />
              {error}
            </div>
          ) : null}
          {body}
        </div>
      </main>
    </div>
  );
}
