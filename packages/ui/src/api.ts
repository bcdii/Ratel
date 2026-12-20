import { useEffect, useRef } from 'react';
import type { AnalysisReport, Architecture, ChangedFile, ChangeSession, ProjectInfo, ReviewDecision } from '@ratel-dev/core';
import { t } from './i18n';

export type {
  AnalysisReport,
  Architecture,
  ArchitectureLink,
  ArchitectureModule,
  ArchitecturePackage,
  ChangedFile,
  ChangeSession,
  ContractChange,
  Evidence,
  ImpactGraph,
  ImpactGraphEdge,
  ImpactGraphNode,
  ReviewDecision,
  Risk,
  Severity,
  SessionEvent,
  ScopeAssessment,
} from '@ratel-dev/core';

export type ProjectSummary = Omit<ProjectInfo, 'files'>;

export interface RecentProject {
  root: string;
  name: string;
  openedAt: string;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  home: string;
  isGitRepo: boolean;
  entries: { name: string; path: string; isGitRepo: boolean }[];
}

export interface SessionListItem {
  id: string;
  startedAt: string;
  endedAt?: string;
  intent?: ChangeSession['intent'];
  ownedByUi: boolean;
  eventCount: number;
  summary?: AnalysisReport['summary'];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      // not json
    }
    throw new Error(serverMessage(message));
  }
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

const post = <T>(url: string, body: unknown) =>
  request<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  /** null when no project has been chosen yet. */
  project: () => request<ProjectSummary | null>('/api/project'),
  openProject: (path: string) => post<{ root: string }>('/api/project/open', { path }),
  pickProject: () => post<{ root?: string; cancelled?: boolean }>('/api/project/pick', {}),
  recentProjects: () => request<RecentProject[]>('/api/projects/recent'),
  listDir: (path?: string) => request<DirectoryListing>(`/api/fs/list${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  live: () => request<AnalysisReport>('/api/live'),
  architecture: () => request<Architecture>('/api/architecture'),
  sessions: () => request<SessionListItem[]>('/api/sessions'),
  session: (id: string) => request<ChangeSession>(`/api/sessions/${encodeURIComponent(id)}`),
  startSession: (intent: string) => post<ChangeSession>('/api/sessions', { intent }),
  stopSession: (id: string) => post<ChangeSession>(`/api/sessions/${encodeURIComponent(id)}/stop`, {}),
  openFile: (file: string, line?: number) => post<{ opened: string }>('/api/open-file', { file, ...(line ? { line } : {}) }),
  decisions: () => request<ReviewDecision[]>('/api/decisions'),
  decide: (body: { decision: 'approved' | 'rejected'; fingerprint: string; sessionId?: string; note?: string }) => post<ReviewDecision>('/api/decisions', body),
  reportUrl: (id: string) => `/api/sessions/${encodeURIComponent(id)}/report.md`,
  patch: (change: ChangedFile, base: string | null) => {
    const q = new URLSearchParams({ file: change.path, status: change.status });
    if (change.oldPath) q.set('oldPath', change.oldPath);
    if (change.untracked) q.set('untracked', '1');
    if (change.binary) q.set('binary', '1');
    if (base) q.set('base', base);
    return request<string>(`/api/patch?${q}`);
  },
};

export type ServerEvent = 'sessions' | 'session' | 'worktree' | 'project' | 'decisions';

/** Subscribes to server-sent events. The handler always sees the latest closure. */
export function useServerEvents(handler: (event: ServerEvent, data: { id?: string }) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const source = new EventSource('/api/events');
    const listen = (name: ServerEvent) =>
      source.addEventListener(name, (e) => ref.current(name, JSON.parse((e as MessageEvent<string>).data || '{}') as { id?: string }));
    listen('sessions');
    listen('session');
    listen('worktree');
    listen('project');
    listen('decisions');
    return () => source.close();
  }, []);
}

/** The server answers in English; known messages are shown in the interface language. */
const SERVER_MESSAGES: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^Folder not found: (.+)$/s, (m) => t('Folder not found: {path}', { path: m[1] })],
  [/^Not a folder: (.+)$/s, (m) => t('Not a folder: {path}', { path: m[1] })],
  [/^Could not read the folder: (.+)$/s, (m) => t('Could not read the folder: {path}', { path: m[1] })],
  [/^(.+) is not a git repository\. /s, (m) => t('{path} is not a git repository. Ratel uses git to know what changed: run "git init" and make an initial commit in that folder.', { path: m[1] })],
  [/^Use an absolute path, for example (.+)\.$/s, (m) => t('Use an absolute path, for example {path}.', { path: m[1] })],
  [/^Could not open the folder picker: (.+)$/s, (m) => t('Could not open the folder picker: {reason}', { reason: m[1] })],
  [/^Could not open the editor: (.+)$/s, (m) => t('Could not open the editor: {reason}', { reason: m[1] })],
];

function serverMessage(message: string): string {
  for (const [re, make] of SERVER_MESSAGES) {
    const m = re.exec(message);
    if (m) return make(m);
  }
  return t(message);
}

/** Fixed server messages, listed so they are translated (see serverMessage). */
export const FIXED_SERVER_MESSAGES = [
  t('Provide a folder path.'),
  t('No folder picker found (install zenity or kdialog). Use the folder browser or paste the path instead.'),
  t('No project open. Choose a project first.'),
  t('File not found.'),
  t('Nothing to review: there is no analysis with changes.'),
  t('The changes have moved on since you opened this analysis. Review again before deciding.'),
  t('This session is monitored by another process (CLI or MCP) and must be stopped there.'),
  t('Invalid path'),
  t('Session not found'),
];
