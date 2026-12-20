import type { Severity } from './api';

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString('en', { dateStyle: 'short', timeStyle: 'medium' });
}

export function duration(fromIso: string, toIso?: string): string {
  const ms = (toIso ? new Date(toIso).getTime() : Date.now()) - new Date(fromIso).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)}h ${min % 60}min`;
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export const STATUS_LABEL: Record<string, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
};

export const STATUS_TITLE: Record<string, string> = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  'type-changed': 'Type changed',
};

export const SCOPE_LABEL: Record<string, string> = {
  'in-scope': 'in scope',
  related: 'related',
  unrelated: 'out of scope?',
  undetermined: 'undetermined',
};

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 8) : 'no commits';
}

export function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

export function dirName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i + 1);
}

/** Breadcrumbs for an absolute path: "/home/me/app" or a Windows path such as "C:\\Users\\me\\app". */
export function segments(p: string): { label: string; path: string }[] {
  const drive = /^([a-zA-Z]:)[\\/]?/.exec(p);
  if (drive) {
    const root = `${drive[1]!.toUpperCase()}\\`;
    const parts = p.slice(drive[0].length).split(/[\\/]/).filter(Boolean);
    return [{ label: drive[1]!.toUpperCase(), path: root }, ...parts.map((label, i) => ({ label, path: root + parts.slice(0, i + 1).join('\\') }))];
  }
  const parts = p.split('/').filter(Boolean);
  return [{ label: '/', path: '/' }, ...parts.map((label, i) => ({ label, path: `/${parts.slice(0, i + 1).join('/')}` }))];
}

/** An example path in the style of the user's system, based on their home folder. */
export function examplePath(home: string | undefined): string {
  if (!home) return '/home/you/projects/my-app';
  const sep = /^[a-zA-Z]:/.test(home) ? '\\' : '/';
  return `${home.replace(/[\\/]+$/, '')}${sep}projects${sep}my-app`;
}
