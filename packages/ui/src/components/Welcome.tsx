import { TriangleExclamationPoint } from '../icons';
import { t } from '../i18n';
import type { ThemePreference } from '../theme';
import { OpenProject } from './OpenProject';
import { LanguageSwitch, THEMES } from './Settings';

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
        <div className="welcome-switches">
          <LanguageSwitch compact />
          <div className="segmented" role="group" aria-label={t('Theme')}>
            {THEMES().map((th) => (
              <button key={th.id} type="button" aria-pressed={theme === th.id} title={th.label} onClick={() => onTheme(th.id)}>
                <th.icon size={14} />
                {theme === th.id ? th.label : null}
              </button>
            ))}
          </div>
        </div>
      </div>

      <main className="welcome-main">
        <div className="welcome-intro">
          <h1>{t('Choose a project to get started')}</h1>
          <p>{t('Ratel follows the changes in your project and shows what changed, what it affects and what deserves attention. Nothing is analysed until you choose a folder.')}</p>
        </div>
        {error ? (
          <div className="banner error">
            <TriangleExclamationPoint size={16} />
            {error}
          </div>
        ) : null}
        <OpenProject embedded currentRoot={undefined} onClose={() => undefined} onOpened={onOpened} />
        <p className="welcome-foot t3 xs">{t('Everything runs locally on this machine. Your code never leaves your computer.')}</p>
      </main>
    </div>
  );
}
