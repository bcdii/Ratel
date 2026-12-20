import { ArrowUp, ChevronRight, Folder, FolderGit2, FolderOpen, House, LoaderCircle, TriangleExclamationPoint, X } from '../icons';
import { useEffect, useRef, useState } from 'react';
import { api, type DirectoryListing, type RecentProject } from '../api';
import { relativeTime } from '../format';

interface Props {
  currentRoot: string | undefined;
  onClose(): void;
  onOpened(root: string): void;
  /** Render inline (welcome screen) instead of as a modal dialog. */
  embedded?: boolean;
}

function segments(p: string): { label: string; path: string }[] {
  const parts = p.split('/').filter(Boolean);
  return [{ label: '/', path: '/' }, ...parts.map((label, i) => ({ label, path: `/${parts.slice(0, i + 1).join('/')}` }))];
}

export function OpenProject({ currentRoot, onClose, onOpened, embedded = false }: Props) {
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [listing, setListing] = useState<DirectoryListing>();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const dialogRef = useRef<HTMLDivElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);

  const browse = (p?: string) =>
    api
      .listDir(p)
      .then((l) => {
        setListing(l);
        setError(undefined);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    void api.recentProjects().then(setRecent).catch(() => undefined);
    void browse();
    if (!embedded) dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => !embedded && e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep the current folder (end of the path) in view.
  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [listing?.path]);

  async function open(action: string, run: () => Promise<{ root?: string; cancelled?: boolean }>) {
    setBusy(action);
    setError(undefined);
    try {
      const r = await run();
      if (r.root) onOpened(r.root);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  }

  const panel = (
      <div
        className={`dialog${embedded ? ' dialog-embedded' : ''}`}
        {...(embedded ? {} : { role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'open-title' })}
        ref={dialogRef}
        tabIndex={-1}
      >
        <header className="dialog-head">
          <div>
            <h2 id="open-title">Open project</h2>
            <div className="desc">Choose the folder of a git repository for Ratel to follow.</div>
          </div>
          {embedded ? null : (
            <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close" disabled={!!busy}>
              <X size={16} />
            </button>
          )}
        </header>

        <div className="dialog-body">
          {error ? (
            <div className="banner error">
              <TriangleExclamationPoint size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="open-primary">
            <button type="button" className="btn btn-primary" onClick={() => void open('pick', api.pickProject)} disabled={!!busy}>
              {busy === 'pick' ? <LoaderCircle size={15} className="spin" /> : <FolderOpen size={15} />}
              {busy === 'pick' ? 'Waiting for selection…' : 'Choose folder…'}
            </button>
            <span className="t3 sm">Opens the system folder picker.</span>
          </div>

          <form
            className="path-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) void open('typed', () => api.openProject(typed.trim()));
            }}
          >
            <input
              className="input mono"
              placeholder="/Users/you/projects/my-app"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              aria-label="Folder path"
            />
            <button type="submit" className="btn" disabled={!typed.trim() || !!busy}>
              Open
            </button>
          </form>

          {recent.length ? (
            <section>
              <div className="dialog-label">Recent</div>
              <ul className="pick-list">
                {recent.map((r) => {
                  const current = r.root === currentRoot;
                  return (
                    <li key={r.root}>
                      <button type="button" className="pick-row" onClick={() => void open(r.root, () => api.openProject(r.root))} disabled={!!busy}>
                        <FolderGit2 size={16} />
                        <span className="pick-text">
                          <span className="pick-name">{r.name}</span>
                          <span className="pick-path">{r.root}</span>
                        </span>
                        {current ? <span className="chip chip-ok">open</span> : <span className="t3 xs">{relativeTime(r.openedAt)}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          <section>
            <div className="dialog-label">Browse</div>
            <div className="browser">
              <div className="browser-bar">
                <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => listing?.parent && void browse(listing.parent)} disabled={!listing?.parent} aria-label="Parent folder">
                  <ArrowUp size={15} />
                </button>
                <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => listing && void browse(listing.home)} aria-label="Home folder">
                  <House size={15} />
                </button>
                <nav className="crumbs-path" aria-label="Path" ref={crumbsRef}>
                  {listing
                    ? segments(listing.path).map((s, i, all) => (
                        <span key={s.path} className="crumb">
                          <button type="button" onClick={() => void browse(s.path)} className={i === all.length - 1 ? 'here' : undefined}>
                            {s.label}
                          </button>
                          {i > 0 && i < all.length - 1 ? <ChevronRight size={12} /> : null}
                        </span>
                      ))
                    : null}
                </nav>
              </div>
              <ul className="browser-list">
                {listing && !listing.entries.length ? <li className="t3 sm browser-empty">No subfolders.</li> : null}
                {listing?.entries.map((d) => (
                  <li key={d.path}>
                    <div className="browser-row">
                      <button type="button" className="browser-enter" onClick={() => void browse(d.path)} disabled={!!busy}>
                        {d.isGitRepo ? <FolderGit2 size={16} className="git" /> : <Folder size={16} />}
                        <span className="name">{d.name}</span>
                        {d.isGitRepo ? <span className="chip">git</span> : null}
                      </button>
                      {d.isGitRepo ? (
                        <button type="button" className="btn btn-sm" onClick={() => void open(d.path, () => api.openProject(d.path))} disabled={!!busy}>
                          Open
                        </button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              {listing ? (
                <div className="browser-foot">
                  <span className="pick-path" title={listing.path}>
                    {listing.path}
                  </span>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void open(listing.path, () => api.openProject(listing.path))} disabled={!!busy}>
                    Open this folder
                  </button>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </div>
  );

  if (embedded) return panel;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      {panel}
    </div>
  );
}
