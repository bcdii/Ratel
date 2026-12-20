import { ArrowRight, Bot, CircleCheck, CircleX, Download, Plus, Square } from '../icons';
import { useState } from 'react';
import { api, type ChangeSession, type ReviewDecision, type SessionListItem } from '../api';
import { dateTime, duration, relativeTime } from '../format';
import { SeverityIcon } from './common';
import { History } from './History';
import type { Selection } from './Sidebar';

interface Props {
  sessions: SessionListItem[];
  selected: Selection;
  session: ChangeSession | undefined;
  decisions: ReviewDecision[];
  onSelect(s: Selection): void;
  onOpenMonitor(): void;
  onStart(intent: string): Promise<void>;
  onStop(): Promise<void>;
}

export function HistoryView({ sessions, selected, session, decisions, onSelect, onOpenMonitor, onStart, onStop }: Props) {
  const [intent, setIntent] = useState('');
  const [busy, setBusy] = useState(false);
  const current = selected.kind === 'session' ? sessions.find((s) => s.id === selected.id) : undefined;
  const sessionDecisions = session ? decisions.filter((d) => d.sessionId === session.id) : decisions.filter((d) => !d.sessionId);

  return (
    <div className="hist">
      <section className="panel hist-list">
        <header className="panel-head">
          <h3>Sessions</h3>
        </header>
        <form
          className="hist-new"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            void onStart(intent.trim()).finally(() => {
              setBusy(false);
              setIntent('');
            });
          }}
        >
          <input className="input" placeholder="Request for the new session (optional)" value={intent} onChange={(e) => setIntent(e.target.value)} />
          <button type="submit" className="btn btn-sm" disabled={busy}>
            <Plus size={14} /> Start
          </button>
        </form>
        <ul className="hl">
          <li>
            <button type="button" className={`hl-row${selected.kind === 'live' ? ' active' : ''}`} onClick={() => onSelect({ kind: 'live' })}>
              <span className="hl-dot live" />
              <span className="hl-body">
                <span className="hl-t">Working tree</span>
                <span className="hl-s">Everything not yet committed</span>
              </span>
            </button>
          </li>
          {sessions.map((s) => (
            <li key={s.id}>
              <button type="button" className={`hl-row${selected.kind === 'session' && selected.id === s.id ? ' active' : ''}`} onClick={() => onSelect({ kind: 'session', id: s.id })}>
                <span className={`hl-dot${s.endedAt ? '' : ' live'}`} />
                <span className="hl-body">
                  <span className="hl-t">{s.intent?.request || 'Session without a request'}</span>
                  <span className="hl-s">
                    {s.intent?.source?.startsWith('mcp') ? <Bot size={12} /> : null}
                    {relativeTime(s.startedAt)}
                    {s.summary ? ` · ${s.summary.filesChanged} file${s.summary.filesChanged === 1 ? '' : 's'}` : ''}
                    {s.endedAt ? '' : ' · active'}
                  </span>
                </span>
                {s.summary?.highestSeverity && s.summary.highestSeverity !== 'info' ? <SeverityIcon severity={s.summary.highestSeverity} size={14} /> : null}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <div className="hist-main">
        <section className="panel">
          <header className="panel-head">
            <h3>{session ? session.intent?.request || 'Session without a request' : 'Working tree'}</h3>
            <div className="row-gap">
              {session && !session.endedAt && current?.ownedByUi ? (
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void onStop()}>
                  <Square size={12} /> End
                </button>
              ) : null}
              {session?.latestReport ? (
                <a className="btn btn-sm" href={api.reportUrl(session.id)} download>
                  <Download size={14} /> Export
                </a>
              ) : null}
              <button type="button" className="btn btn-sm" onClick={onOpenMonitor}>
                View analysis <ArrowRight size={13} />
              </button>
            </div>
          </header>
          {session ? (
            <div className="hist-meta t2 sm">
              Started {dateTime(session.startedAt)} · {duration(session.startedAt, session.endedAt)} {session.endedAt ? '' : '· monitoring'}
            </div>
          ) : null}
          {sessionDecisions.length ? (
            <ul className="dec-list">
              {sessionDecisions.map((d) => (
                <li key={d.id} className={d.decision}>
                  {d.decision === 'approved' ? <CircleCheck size={15} /> : <CircleX size={15} />}
                  <span>
                    <strong>{d.decision === 'approved' ? 'Approved' : 'Rejected'}</strong> · {d.filesChanged} file{d.filesChanged === 1 ? '' : 's'}
                    {d.note ? <span className="t2"> · “{d.note}”</span> : null}
                  </span>
                  <time className="t3 xs">{dateTime(d.at)}</time>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        {session ? <History session={session} /> : null}
      </div>
    </div>
  );
}
