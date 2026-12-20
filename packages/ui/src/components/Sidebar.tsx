import { Activity, Boxes, ChevronsUpDown, FileDiff, FolderGit2, GitBranch, HardDrive, History, Network, Settings2, TriangleExclamationPoint, type IconComponent } from '../icons';
import type { ProjectSummary, SessionListItem } from '../api';

export type Selection = { kind: 'live' } | { kind: 'session'; id: string };
export type View = 'monitor' | 'changes' | 'map' | 'architecture' | 'risks' | 'history' | 'settings';

interface Props {
  project: ProjectSummary;
  view: View;
  sessions: SessionListItem[];
  selected: Selection;
  counts: Partial<Record<View, number>>;
  onView(view: View): void;
  onSelect(selection: Selection): void;
  onOpenProject(): void;
}

const NAV: { id: View; label: string; icon: IconComponent }[] = [
  { id: 'monitor', label: 'Monitor', icon: Activity },
  { id: 'map', label: 'Impact map', icon: Network },
  { id: 'architecture', label: 'Architecture', icon: Boxes },
  { id: 'changes', label: 'Changes', icon: FileDiff },
  { id: 'risks', label: 'Risks', icon: TriangleExclamationPoint },
  { id: 'history', label: 'History', icon: History },
];

export function Sidebar({ project, view, sessions, selected, counts, onView, onSelect, onOpenProject }: Props) {
  const active = sessions.filter((s) => !s.endedAt);
  return (
    <aside className="side">
      <div className="side-brand">
        <img src="/favicon.svg" alt="" width={26} height={26} />
        <div>
          <div className="side-name">Ratel</div>
          <div className="side-tag">Stay on top of what your changes affect</div>
        </div>
      </div>

      <button type="button" className="side-project" onClick={onOpenProject} title={`${project.root}\nSwitch project`}>
        <FolderGit2 size={16} />
        <span className="sp-text">
          <span className="sp-name">{project.name}</span>
          <span className="sp-meta">
            <GitBranch size={11} /> {project.branch ?? 'detached'}
          </span>
        </span>
        <ChevronsUpDown size={14} className="t3" />
      </button>

      <nav className="side-menu" aria-label="Navigation">
        {NAV.map((n) => (
          <button key={n.id} type="button" className={`sm-item${view === n.id ? ' active' : ''}`} onClick={() => onView(n.id)} aria-current={view === n.id ? 'page' : undefined}>
            <n.icon size={17} />
            <span>{n.label}</span>
            {counts[n.id] ? <span className="sm-count tnum">{counts[n.id]}</span> : null}
          </button>
        ))}

        {active.length ? (
          <div className="sm-group">
            <div className="sm-label">Active sessions</div>
            {active.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`sm-session${selected.kind === 'session' && selected.id === s.id ? ' active' : ''}`}
                onClick={() => {
                  onSelect({ kind: 'session', id: s.id });
                  onView('monitor');
                }}
                title={s.intent?.request}
              >
                <span className="live-dot" />
                <span className="sm-session-t">{s.intent?.request || 'Session without a request'}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="sm-sep" />
        <button type="button" className="sm-item" onClick={onOpenProject}>
          <FolderGit2 size={17} />
          <span>Projects</span>
        </button>
        <button type="button" className={`sm-item${view === 'settings' ? ' active' : ''}`} onClick={() => onView('settings')}>
          <Settings2 size={17} />
          <span>Settings</span>
        </button>
      </nav>

      <div className="side-foot">
        <div className="sf-card">
          <div className="sf-row">
            <span className="live-dot" />
            <strong>Monitoring on</strong>
          </div>
          <div className="sf-sub">Saved files are analysed within seconds.</div>
        </div>
        <div className="sf-card">
          <div className="sf-row">
            <HardDrive size={14} className="sf-ok" />
            <strong>100% local</strong>
          </div>
          <div className="sf-sub">Your code never leaves this computer. No external servers.</div>
        </div>
        <div className="sf-meta">Open source · MIT · v0.1.0</div>
      </div>
    </aside>
  );
}
