import { HardDrive, Languages, Monitor as MonitorIcon, Moon, Plug, Sun } from '../icons';
import type { ProjectSummary } from '../api';
import { getLocale, LOCALES, perLocale, setLocale, t, tr } from '../i18n';
import type { ThemePreference } from '../theme';

export const THEMES = perLocale<{ id: ThemePreference; label: string; icon: typeof Sun }[]>(() => [
  { id: 'system', label: t('System'), icon: MonitorIcon },
  { id: 'light', label: t('Light'), icon: Sun },
  { id: 'dark', label: t('Dark'), icon: Moon },
]);

/** Language picker, also shown on the welcome screen. */
export function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const current = getLocale();
  return (
    <div className="segmented" role="group" aria-label={t('Language')}>
      {LOCALES.map((l) => (
        <button key={l.id} type="button" lang={l.id} aria-pressed={current === l.id} title={l.label} onClick={() => setLocale(l.id)}>
          {compact ? l.id.toUpperCase() : l.label}
        </button>
      ))}
    </div>
  );
}

export function Settings({ project, theme, onTheme }: { project: ProjectSummary; theme: ThemePreference; onTheme(t: ThemePreference): void }) {
  return (
    <div className="settings">
      <section className="panel">
        <header className="panel-head">
          <h3>{t('Appearance')}</h3>
        </header>
        <div className="set-row">
          <div>
            <div className="set-t">{t('Theme')}</div>
            <div className="set-d">{t('Dark by default. “System” follows your OS.')}</div>
          </div>
          <div className="segmented" role="group" aria-label={t('Theme')}>
            {THEMES().map((th) => (
              <button key={th.id} type="button" aria-pressed={theme === th.id} onClick={() => onTheme(th.id)}>
                <th.icon size={14} />
                {th.label}
              </button>
            ))}
          </div>
        </div>
        <div className="set-row set-row-sep">
          <div>
            <div className="set-t">
              <Languages size={15} /> {t('Language')}
            </div>
            <div className="set-d">{t('Language of the interface. Commands, the CLI and the MCP server stay in English.')}</div>
          </div>
          <LanguageSwitch />
        </div>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h3>
            <Plug size={15} /> {t('AI agents (MCP)')}
          </h3>
        </header>
        <div className="set-row col">
          <div className="set-d">{t('To let Claude Code report the task and open sessions automatically, register the MCP server for this project:')}</div>
          <code className="set-code">claude mcp add ratel -- npx -y @ratel-dev/mcp --root {project.root}</code>
        </div>
      </section>

      <section className="panel">
        <header className="panel-head">
          <h3>
            <HardDrive size={15} /> {t('Privacy')}
          </h3>
        </header>
        <div className="set-row col">
          <div className="set-d">
            {tr('All analysis runs on this computer: git, file reads and static analysis. Sessions and decisions are stored in {folder}, which git ignores. The interface only accepts local connections.', {
              folder: <code>{project.root}/.ratel</code>,
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
