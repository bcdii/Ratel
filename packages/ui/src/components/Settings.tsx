import { HardDrive, Monitor as MonitorIcon, Moon, Plug, Sun } from '../icons';
import type { ProjectSummary } from '../api';
import type { ThemePreference } from '../theme';

const THEMES: { id: ThemePreference; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'System', icon: MonitorIcon },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

export function Settings({ project, theme, onTheme }: { project: ProjectSummary; theme: ThemePreference; onTheme(t: ThemePreference): void }) {
  return (
    <div className="settings">
      <section className="panel">
        <header className="panel-head">
          <h3>Appearance</h3>
        </header>
        <div className="set-row">
          <div>
            <div className="set-t">Theme</div>
            <div className="set-d">Dark by default. “System” follows your OS.</div>
          </div>
          <div className="segmented" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" aria-pressed={theme === t.id} onClick={() => onTheme(t.id)}>
                <t.icon size={14} />
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h3>
            <Plug size={15} /> AI agents (MCP)
          </h3>
        </header>
        <div className="set-row col">
          <div className="set-d">To let Claude Code report the task and open sessions automatically, register the MCP server for this project:</div>
          <code className="set-code">claude mcp add ratel -- npx -y @ratel/mcp --root {project.root}</code>
        </div>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h3>
            <HardDrive size={15} /> Privacy
          </h3>
        </header>
        <div className="set-row col">
          <div className="set-d">
            All analysis runs on this computer: git, file reads and static analysis. Sessions and decisions are stored in <code>{project.root}/.ratel</code>, which git ignores. The interface only accepts
            local connections.
          </div>
        </div>
      </section>
    </div>
  );
}
