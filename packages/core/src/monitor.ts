import { watch, type FSWatcher } from 'node:fs';
import { ImportCache } from './dependency.js';
import { analyze } from './engine.js';
import { getChanges, headSha } from './git.js';
import type { ProtectionRule } from './protection.js';
import { isIgnoredPath, resolveProjectRoot } from './scanner.js';
import { pushEvent, SessionStore } from './session.js';
import type { AnalysisReport, ChangeIntent, ChangeSession } from './types.js';
import { toPosix } from './util.js';

export interface MonitorOptions {
  root: string;
  intent?: ChangeIntent;
  /** Quiet period before re-analysing after the last file event. Default: 800ms. */
  debounceMs?: number;
  rules?: ProtectionRule[];
  onAnalysis?: (report: AnalysisReport, session: ChangeSession) => void;
  onChange?: (files: string[]) => void;
  onError?: (error: unknown) => void;
}

export interface Monitor {
  session: ChangeSession;
  store: SessionStore;
  /** Files that already had uncommitted changes when the session started. */
  preexisting: string[];
  /** Forces an analysis now (also used after an intent update). */
  analyzeNow(): Promise<AnalysisReport | undefined>;
  setIntent(intent: ChangeIntent): Promise<void>;
  /** Records an event reported by an agent (decision, command run, note...). */
  recordEvent(data: Record<string, unknown>): Promise<void>;
  readonly active: boolean;
  stop(): Promise<ChangeSession>;
}

const MAX_PATHS_PER_EVENT = 50;

/**
 * Starts a Change Session: watches the project, batches file events and
 * re-runs the analysis against the HEAD captured when the session started.
 */
export async function startMonitor(options: MonitorOptions): Promise<Monitor> {
  const root = await resolveProjectRoot(options.root);
  const store = new SessionStore(root);
  const base = (await headSha(root)) ?? null;
  const session = await store.create({ base, ...(options.intent ? { intent: options.intent } : {}) });

  // Changes made before the session would otherwise be attributed to it.
  const preexisting = (await getChanges(root, base)).map((c) => c.path).filter((p) => !isIgnoredPath(p));
  if (preexisting.length) {
    pushEvent(session, 'preexisting.changes', { count: preexisting.length, files: preexisting.slice(0, MAX_PATHS_PER_EVENT) });
    await store.save(session);
  }
  const cache = new ImportCache();
  const debounceMs = options.debounceMs ?? 800;

  let pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<AnalysisReport | undefined> | undefined;
  let rerun = false;
  let stopped = false;

  const run = async (): Promise<AnalysisReport | undefined> => {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async () => {
      try {
        const report = await analyze({
          root,
          base: session.base ?? 'HEAD',
          ...(session.intent ? { intent: session.intent } : {}),
          cache,
          ...(options.rules ? { rules: options.rules } : {}),
        });
        session.latestReport = report;
        pushEvent(session, 'analysis.completed', {
          filesChanged: report.summary.filesChanged,
          risks: report.risks.length,
          highestSeverity: report.summary.highestSeverity,
          durationMs: report.durationMs,
        });
        await store.save(session);
        options.onAnalysis?.(report, session);
        return report;
      } catch (error) {
        pushEvent(session, 'analysis.failed', { message: error instanceof Error ? error.message : String(error) });
        await store.save(session).catch(() => undefined);
        options.onError?.(error);
        return undefined;
      } finally {
        running = undefined;
        if (rerun && !stopped) {
          rerun = false;
          void run();
        }
      }
    })();
    return running;
  };

  const flush = () => {
    timer = undefined;
    const files = [...pending].sort();
    pending = new Set();
    if (!files.length || stopped) return;
    pushEvent(session, 'fs.change', {
      count: files.length,
      files: files.slice(0, MAX_PATHS_PER_EVENT),
    });
    options.onChange?.(files);
    void run();
  };

  const watcher: FSWatcher = watch(root, { recursive: true }, (_event, filename) => {
    if (!filename || stopped) return;
    const rel = toPosix(filename.toString());
    if (isIgnoredPath(rel)) return;
    pending.add(rel);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  });
  watcher.on('error', (e) => options.onError?.(e));

  return {
    session,
    store,
    preexisting,
    analyzeNow: run,
    async setIntent(intent) {
      session.intent = intent;
      pushEvent(session, 'intent.set', { ...intent });
      await store.save(session);
      await run();
    },
    async recordEvent(data) {
      pushEvent(session, 'agent.event', data);
      await store.save(session);
    },
    get active() {
      return !stopped;
    },
    async stop() {
      if (stopped) return session;
      stopped = true;
      if (timer) clearTimeout(timer);
      watcher.close();
      if (running) await running;
      session.endedAt = new Date().toISOString();
      pushEvent(session, 'session.stopped');
      await store.save(session);
      return session;
    },
  };
}
