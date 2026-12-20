import { Bot, CircleStop, FileDiff, FileStack, History as HistoryIcon, Play, ScanSearch, Target, TriangleExclamationPoint, type IconComponent } from '../icons';
import type { ChangeSession, SessionEvent } from '../api';
import { dateTime, SEVERITY_LABEL } from '../format';
import { Empty } from './common';

interface Described {
  icon: IconComponent;
  tone?: 'accent' | 'ok' | 'warn' | 'bad';
  title: string;
  detail?: string;
}

function describe(e: SessionEvent): Described {
  const d = (e.data ?? {}) as Record<string, unknown>;
  switch (e.type) {
    case 'session.started':
      return { icon: Play, title: 'Session started', detail: d.base ? `Base ${String(d.base).slice(0, 8)}` : 'Repository without commits' };
    case 'session.stopped':
      return { icon: CircleStop, title: 'Session ended' };
    case 'intent.set':
      return { icon: Target, tone: 'accent', title: 'Intent set', detail: String(d.request ?? '') };
    case 'fs.change': {
      const files = (d.files as string[] | undefined) ?? [];
      const n = Number(d.count ?? files.length);
      const more = n - files.length;
      return { icon: FileDiff, title: `${n} file${n === 1 ? '' : 's'} changed`, detail: files.join(', ') + (more > 0 ? ` +${more}` : '') };
    }
    case 'preexisting.changes': {
      const files = (d.files as string[] | undefined) ?? [];
      return {
        icon: FileStack,
        tone: 'warn',
        title: 'Pre-existing changes',
        detail: `${String(d.count)} file(s) were already changed before the session and are included in the analyses: ${files.join(', ')}`,
      };
    }
    case 'analysis.completed': {
      const sev = d.highestSeverity as keyof typeof SEVERITY_LABEL | null;
      const bad = sev === 'critical' || sev === 'high';
      return {
        icon: ScanSearch,
        tone: bad ? 'bad' : sev === 'medium' ? 'warn' : 'ok',
        title: 'Analysis completed',
        detail: `${String(d.filesChanged)} file(s) · ${String(d.risks)} risk(s)${sev ? ` · highest: ${SEVERITY_LABEL[sev].toLowerCase()}` : ''} · ${String(d.durationMs)} ms`,
      };
    }
    case 'analysis.failed':
      return { icon: TriangleExclamationPoint, tone: 'bad', title: 'Analysis failed', detail: String(d.message ?? '') };
    case 'agent.event': {
      const files = (d.files as string[] | undefined)?.join(', ');
      return { icon: Bot, tone: 'accent', title: `Agent · ${String(d.kind ?? 'event')}`, detail: [String(d.message ?? ''), files].filter(Boolean).join(' — ') };
    }
    default:
      return { icon: HistoryIcon, title: e.type };
  }
}

export function History({ session }: { session: ChangeSession | undefined }) {
  if (!session) {
    return (
      <Empty icon={HistoryIcon} title="No history">
        The working tree has no timeline. Start a session to record every change, analysis and agent event.
      </Empty>
    );
  }
  const events = [...session.events].reverse();
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>Timeline</h2>
          <div className="desc">{session.events.length} events, newest first</div>
        </div>
      </header>
      <ol className="timeline">
        {events.map((e, i) => {
          const d = describe(e);
          return (
            <li key={i} className="tl">
              <span className={`ic${d.tone ? ` ${d.tone}` : ''}`}>
                <d.icon size={14} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="t">{d.title}</div>
                {d.detail ? <div className="d">{d.detail}</div> : null}
              </div>
              <time>{dateTime(e.at)}</time>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
