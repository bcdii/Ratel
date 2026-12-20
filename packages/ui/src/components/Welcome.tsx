import { Monitor, Moon, Sun, TriangleExclamationPoint } from '../icons';
import type { ThemePreference } from '../theme';
import { OpenProject } from './OpenProject';

const THEMES: { id: ThemePreference; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

/** Shown while no project is open: nothing is analysed or watched until the user picks one. */
export function Welcome({
  theme,
  onTheme,
  onOpened,
  error,
}: {
  theme: ThemePreference;
  onTheme(t: ThemePreference): void;
  onOpened(): void;
  error?: string | undefined;
}) {
  return (
    <div className="welcome">
      <div className="welcome-top">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          Ratel
          <span className="version">beta</span>
        </div>
        <div className="segmented" role="group" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t.id} type="button" aria-pressed={theme === t.id} title={t.label} onClick={() => onTheme(t.id)}>
              <t.icon size={14} />
              {theme === t.id ? t.label : null}
            </button>
          ))}
        </div>
      </div>

      <main className="welcome-main">
        <div className="welcome-intro">
          <h1>Choose a project to get started</h1>
          <p>Ratel follows the changes in your project and shows what changed, what it affects and what deserves attention. Nothing is analysed until you choose a folder.</p>
        </div>
        {error ? (
          <div className="banner error">
            <TriangleExclamationPoint size={16} />
            {error}
          </div>
        ) : null}
        <OpenProject embedded currentRoot={undefined} onClose={() => undefined} onOpened={onOpened} />
        <p className="welcome-foot t3 xs">Everything runs locally on this machine. Your code never leaves your computer.</p>
      </main>
    </div>
  );
}
