import { CircleCheck, CircleExclamationPoint, Info, OctagonExclamationPoint, TriangleExclamationPoint, type IconComponent } from '../icons';
import type { ReactNode } from 'react';
import type { Severity } from '../api';
import { baseName, dirName, SEVERITY_LABEL } from '../format';
import { t } from '../i18n';

export const SEVERITY_ICON: Record<Severity, IconComponent> = {
  critical: OctagonExclamationPoint,
  high: TriangleExclamationPoint,
  medium: CircleExclamationPoint,
  low: Info,
  info: Info,
};

export function SeverityIcon({ severity, size = 16 }: { severity: Severity; size?: number }) {
  const Icon = SEVERITY_ICON[severity];
  return (
    <span className={`sev sev-${severity}`} aria-label={SEVERITY_LABEL()[severity]} title={SEVERITY_LABEL()[severity]}>
      <Icon size={size} />
    </span>
  );
}

/** Severity as icon + label. `pill` adds a tinted background (used sparingly, e.g. header status). */
export function Severity({ severity, pill = false }: { severity: Severity | null; pill?: boolean }) {
  if (!severity) {
    return (
      <span className={`sev sev-ok${pill ? ' sev-pill' : ''}`}>
        <CircleCheck size={15} />
        {t('No risks')}
      </span>
    );
  }
  const Icon = SEVERITY_ICON[severity];
  return (
    <span className={`sev sev-${severity}${pill ? ' sev-pill' : ''}`}>
      <Icon size={15} />
      {SEVERITY_LABEL()[severity]}
    </span>
  );
}

export function Path({ path }: { path: string }) {
  return (
    <span className="path" title={path}>
      <span className="dir">{dirName(path)}</span>
      <span className="base">{baseName(path)}</span>
    </span>
  );
}

export function DiffStat({ additions, deletions, binary }: { additions: number; deletions: number; binary?: boolean }) {
  if (binary) return <span className="t3 xs">{t('binary')}</span>;
  const total = additions + deletions;
  const blocks = 5;
  const a = total ? Math.round((additions / total) * blocks) : 0;
  const d = total ? Math.min(blocks - a, Math.round((deletions / total) * blocks)) : 0;
  return (
    <span className="diffstat">
      <span className="add">+{additions}</span>
      <span className="del">−{deletions}</span>
      <span className="diffbar" aria-hidden>
        {Array.from({ length: blocks }, (_, i) => (
          <i key={i} className={i < a ? 'a' : i < a + d ? 'd' : ''} />
        ))}
      </span>
    </span>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: IconComponent; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="ic">
        <Icon size={20} />
      </div>
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  );
}
