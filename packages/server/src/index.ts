import { execFile } from 'node:child_process';
import { existsSync, promises as fs, watch, type FSWatcher } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  analyze,
  buildArchitecture,
  DecisionStore,
  getPatch,
  ImportCache,
  isGitRepo,
  resolveProjectRoot,
  scanProject,
  SessionStore,
  startMonitor,
  toMarkdown,
  watchTree,
  type AnalysisReport,
  type ChangedFile,
  type ChangeSession,
  type Monitor,
} from '@ratel-dev/core';

export interface UiServerOptions {
  /** Any path inside the project to open at start. Omit to start with no project (the UI asks for one). */
  root?: string;
  /** With no root: reopen the most recent project that still exists (default false). */
  restoreLast?: boolean;
  /** Default 4319. Use 0 for a random free port. */
  port?: number;
  /** Folder with the built web UI. Defaults to @ratel-dev/ui/dist. */
  staticDir?: string;
  /** Where user-level data (recent projects) is kept. Default: ~/.ratel (or $RATEL_CONFIG_DIR). */
  configDir?: string;
  /** Folder chooser used by "Choose folder…". Defaults to the operating system's dialog; the desktop app passes its own. */
  pickFolder?: () => Promise<string | null>;
}

export interface UiServer {
  url: string;
  port: number;
  /** Root of the project currently open, or null before one is chosen. */
  readonly root: string | null;
  /** Opens another project (any path inside a git repository); connected UIs switch to it. Resolves to its root. */
  openProject(path: string): Promise<string>;
  close(): Promise<void>;
}

export interface SessionListItem {
  id: string;
  startedAt: string;
  endedAt?: string;
  intent?: ChangeSession['intent'];
  /** Monitored by this server process (can be stopped from the UI). */
  ownedByUi: boolean;
  eventCount: number;
  summary?: AnalysisReport['summary'];
}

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

const HOST = '127.0.0.1';
const MAX_RECENT = 10;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function defaultStaticDir(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    return path.join(path.dirname(require.resolve('@ratel-dev/ui/package.json')), 'dist');
  } catch {
    return undefined;
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(data);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  // Requiring application/json forces a CORS preflight for cross-site requests, which we never answer.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Expected application/json');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, 'Body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

/** True when `target` is `base` itself or inside it (on Windows, a path on another drive is outside). */
function isInside(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * A project-relative path as git writes it (forward slashes). Backslashes and drive letters are refused:
 * on Windows they would let "..\\" or "C:" escape the checks below.
 */
function safeRelative(p: string | null): string {
  if (!p) throw new HttpError(400, 'Missing file');
  if (p.includes('\\') || p.includes('\0') || /^[a-zA-Z]:/.test(p)) throw new HttpError(400, 'Invalid path');
  const norm = path.posix.normalize(p);
  if (norm === '..' || norm.startsWith('../') || path.posix.isAbsolute(norm)) throw new HttpError(400, 'Invalid path');
  return norm;
}

/** Expands "~" and requires an absolute path. */
function absolutePath(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new HttpError(400, 'Provide a folder path.');
  let p = input.trim();
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p)) {
    const example = process.platform === 'win32' ? 'C:\\Users\\you\\projects\\app' : '/home/you/projects/app';
    throw new HttpError(400, `Use an absolute path, for example ${example}.`);
  }
  return path.resolve(p);
}

/** Runs a dialog command; resolves to its trimmed output, or null when the user cancelled. */
function runDialog(cmd: string, args: string[], isCancel: (code: number | null, stderr: string) => boolean): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10 * 60 * 1000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const code = typeof error.code === 'number' ? error.code : null;
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reject(Object.assign(new Error('not found'), { missing: true }));
        if (isCancel(code, `${stderr}${error.message}`)) return resolve(null);
        return reject(new HttpError(500, `Could not open the folder picker: ${stderr || error.message}`));
      }
      resolve(stdout.trim() || null);
    });
  });
}

const PICKER_PROMPT = 'Select the project folder for Ratel to follow';

/**
 * Opens the operating system's folder chooser. Resolves to the chosen path, or null if the user cancelled.
 * macOS: osascript. Windows: PowerShell with the Windows Forms dialog. Linux: zenity, then kdialog.
 */
async function pickFolderNative(): Promise<string | null> {
  if (process.platform === 'darwin') {
    const chosen = await runDialog(
      'osascript',
      ['-e', 'activate', '-e', `POSIX path of (choose folder with prompt "${PICKER_PROMPT}")`],
      (_code, out) => /-128|User canceled|cancelad/i.test(out),
    );
    return chosen ? chosen.replace(/\/$/, '') || '/' : null;
  }
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      `$d.Description = '${PICKER_PROMPT}'`,
      '$d.ShowNewFolderButton = $false',
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
      'if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
    ].join('; ');
    return runDialog('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], () => false);
  }
  try {
    // zenity exits with 1 on cancel; kdialog too.
    return await runDialog('zenity', ['--file-selection', '--directory', `--title=${PICKER_PROMPT}`], (code) => code === 1);
  } catch (e) {
    if (!(e as { missing?: boolean }).missing) throw e;
  }
  try {
    return await runDialog('kdialog', ['--getexistingdirectory', os.homedir(), '--title', PICKER_PROMPT], (code) => code === 1);
  } catch (e) {
    if (!(e as { missing?: boolean }).missing) throw e;
  }
  throw new HttpError(501, 'No folder picker found (install zenity or kdialog). Use the folder browser or paste the path instead.');
}

/** Quotes an argument for cmd.exe. Paths cannot contain double quotes on Windows. */
const winQuote = (arg: string) => (/[\s&()^|<>"]/.test(arg) ? `"${arg.replace(/"/g, '')}"` : arg);

function run(cmd: string, args: string[]): Promise<void> {
  // Editor launchers on Windows are .cmd scripts (code.cmd, cursor.cmd), which Node only starts through a shell.
  const viaShell = process.platform === 'win32' && cmd !== 'cmd';
  const [file, list] = viaShell ? [[cmd, ...args].map(winQuote).join(' '), []] : [cmd, args];
  return new Promise((resolve, reject) =>
    execFile(file, list, { timeout: 15_000, windowsHide: true, shell: viaShell }, (error) => (error ? reject(error) : resolve())),
  );
}

/**
 * Opens a project file in the user's editor: $RATEL_EDITOR (e.g. "cursor -g"), then VS Code ("code -g file:line"),
 * then the system default app. Resolves to what was used.
 */
async function openInEditor(abs: string, line: number | undefined): Promise<string> {
  const target = line ? `${abs}:${line}` : abs;
  const custom = process.env.RATEL_EDITOR?.trim();
  if (custom) {
    const [cmd, ...args] = custom.split(/\s+/);
    await run(cmd!, [...args, target]);
    return cmd!;
  }
  try {
    await run('code', ['-g', target]);
    return 'VS Code';
  } catch {
    // no "code" command: fall back to the OS
  }
  if (process.platform === 'darwin') await run('open', [abs]);
  else if (process.platform === 'win32') await run('cmd', ['/c', 'start', '', abs]);
  else await run('xdg-open', [abs]);
  return 'the default app';
}

/** Everything that belongs to the currently open project. Replaced when another project is opened. */
interface ProjectContext {
  root: string;
  store: SessionStore;
  cache: ImportCache;
  monitors: Map<string, Monitor>;
  close(): Promise<void>;
}

async function openProjectContext(root: string, broadcast: (event: string, data?: unknown) => void): Promise<ProjectContext> {
  const store = new SessionStore(root);
  await store.ensureDir();
  const monitors = new Map<string, Monitor>();

  // Sessions can be written by other processes (MCP server, CLI watch): watch the folder.
  let sessionTimer: NodeJS.Timeout | undefined;
  const sessionWatcher: FSWatcher = watch(store.dir, () => {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => broadcast('sessions'), 150);
  });

  let worktreeTimer: NodeJS.Timeout | undefined;
  const worktreeWatcher = watchTree(root, {
    onChange() {
      clearTimeout(worktreeTimer);
      worktreeTimer = setTimeout(() => broadcast('worktree'), 400);
    },
  });
  sessionWatcher.on('error', () => undefined);

  return {
    root,
    store,
    cache: new ImportCache(),
    monitors,
    async close() {
      clearTimeout(sessionTimer);
      clearTimeout(worktreeTimer);
      sessionWatcher.close();
      worktreeWatcher.close();
      for (const m of monitors.values()) await m.stop();
      monitors.clear();
    },
  };
}

export async function startUiServer(options: UiServerOptions): Promise<UiServer> {
  const staticDir = options.staticDir ?? defaultStaticDir();
  const configDir = options.configDir ?? process.env.RATEL_CONFIG_DIR ?? path.join(os.homedir(), '.ratel');
  const recentFile = path.join(configDir, 'recent.json');
  const clients = new Set<http.ServerResponse>();

  const broadcast = (event: string, data: unknown = {}) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(payload);
  };

  async function readRecent(): Promise<RecentProject[]> {
    try {
      const list = JSON.parse(await fs.readFile(recentFile, 'utf8')) as RecentProject[];
      return Array.isArray(list) ? list.filter((r) => r && typeof r.root === 'string') : [];
    } catch {
      return [];
    }
  }

  async function rememberRecent(root: string): Promise<void> {
    let name = path.basename(root);
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { name?: unknown };
      if (typeof pkg.name === 'string') name = pkg.name;
    } catch {
      // no manifest
    }
    const list = [{ root, name, openedAt: new Date().toISOString() }, ...(await readRecent()).filter((r) => r.root !== root)].slice(0, MAX_RECENT);
    try {
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(recentFile, JSON.stringify(list, null, 2));
    } catch {
      // recents are a convenience; never fail an open because of them
    }
  }

  /** Validates a folder and resolves it to its git repository root. */
  async function resolveOpenable(input: string): Promise<string> {
    let stat;
    try {
      stat = await fs.stat(input);
    } catch {
      throw new HttpError(404, `Folder not found: ${input}`);
    }
    if (!stat.isDirectory()) throw new HttpError(400, `Not a folder: ${input}`);
    if (!(await isGitRepo(input))) {
      throw new HttpError(422, `${input} is not a git repository. Ratel uses git to know what changed: run "git init" and make an initial commit in that folder.`);
    }
    return resolveProjectRoot(input);
  }

  let project: ProjectContext | null = null;
  if (options.root) {
    project = await openProjectContext(await resolveProjectRoot(options.root), broadcast);
    void rememberRecent(project.root);
  } else if (options.restoreLast) {
    for (const recent of await readRecent()) {
      try {
        project = await openProjectContext(await resolveOpenable(recent.root), broadcast);
        void rememberRecent(project.root);
        break;
      } catch {
        // moved, deleted or no longer a git repository: try the next one
      }
    }
  }

  // Serialize project switches so two quick opens cannot interleave.
  let switching: Promise<unknown> = Promise.resolve();
  function switchProject(target: string): Promise<string> {
    const run = switching.then(async () => {
      const root = await resolveOpenable(target);
      if (root !== project?.root) {
        const previous = project;
        project = await openProjectContext(root, broadcast);
        await previous?.close();
      }
      await rememberRecent(root);
      broadcast('project', { root });
      return root;
    });
    switching = run.catch(() => undefined);
    return run;
  }

  const keepAlive = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 20_000);

  let port = options.port ?? 4319;
  const allowedHosts = () => new Set([`localhost:${port}`, `${HOST}:${port}`]);

  async function listDirectory(input: string): Promise<DirectoryListing> {
    let dirents;
    try {
      dirents = await fs.readdir(input, { withFileTypes: true });
    } catch {
      throw new HttpError(404, `Could not read the folder: ${input}`);
    }
    const dirs = dirents.filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('$') && d.name !== 'node_modules');
    const entries = await Promise.all(
      dirs.map(async (d) => {
        const full = path.join(input, d.name);
        return { name: d.name, path: full, isGitRepo: existsSync(path.join(full, '.git')) };
      }),
    );
    entries.sort((a, b) => Number(b.isGitRepo) - Number(a.isGitRepo) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const parent = path.dirname(input);
    return {
      path: input,
      parent: parent === input ? null : parent,
      home: os.homedir(),
      isGitRepo: existsSync(path.join(input, '.git')),
      entries,
    };
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"
    const method = req.method ?? 'GET';
    const ctx = project;

    if (parts[0] === 'project') {
      if (method === 'GET' && parts.length === 1) {
        if (!ctx) return sendJson(res, 200, null);
        const { files: _f, ...info } = await scanProject(ctx.root);
        return sendJson(res, 200, info);
      }
      if (method === 'POST' && parts[1] === 'open') {
        const body = await readJsonBody(req);
        const opened = await switchProject(absolutePath(body.path));
        return sendJson(res, 200, { root: opened });
      }
      if (method === 'POST' && parts[1] === 'pick') {
        await readJsonBody(req);
        const chosen = await (options.pickFolder ?? pickFolderNative)();
        if (!chosen) return sendJson(res, 200, { cancelled: true });
        const opened = await switchProject(chosen);
        return sendJson(res, 200, { root: opened });
      }
    }

    if (method === 'GET' && parts[0] === 'projects' && parts[1] === 'recent') {
      const recent = await readRecent();
      return sendJson(res, 200, recent.filter((r) => existsSync(r.root)));
    }

    if (method === 'GET' && parts[0] === 'fs' && parts[1] === 'list') {
      const requested = url.searchParams.get('path');
      return sendJson(res, 200, await listDirectory(requested ? absolutePath(requested) : ctx ? path.dirname(ctx.root) : os.homedir()));
    }

    if (method === 'GET' && parts[0] === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('event: hello\ndata: {}\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    // Everything below needs an open project.
    if (!ctx) throw new HttpError(409, 'No project open. Choose a project first.');
    const { root, store, monitors, cache } = ctx;

    if (method === 'GET' && parts[0] === 'architecture') {
      return sendJson(res, 200, await buildArchitecture({ root, cache }));
    }

    if (method === 'GET' && parts[0] === 'live') {
      return sendJson(res, 200, await analyze({ root, cache }));
    }

    if (method === 'GET' && parts[0] === 'patch') {
      const file = safeRelative(url.searchParams.get('file'));
      const oldPath = url.searchParams.get('oldPath');
      const baseParam = url.searchParams.get('base');
      const change: ChangedFile = {
        path: file,
        ...(oldPath ? { oldPath: safeRelative(oldPath) } : {}),
        status: (url.searchParams.get('status') as ChangedFile['status']) ?? 'modified',
        untracked: url.searchParams.get('untracked') === '1',
        binary: url.searchParams.get('binary') === '1',
        additions: 0,
        deletions: 0,
      };
      const base = baseParam && /^[0-9a-f]{7,64}$/i.test(baseParam) ? baseParam : null;
      const patch = await getPatch(root, base, change);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(patch);
      return;
    }

    if (method === 'POST' && parts[0] === 'open-file') {
      const body = await readJsonBody(req);
      const rel = safeRelative(typeof body.file === 'string' ? body.file : null);
      const abs = path.join(root, rel);
      const real = await fs.realpath(abs).catch(() => {
        throw new HttpError(404, 'File not found.');
      });
      if (!isInside(await fs.realpath(root), real)) throw new HttpError(400, 'Invalid path');
      const line = typeof body.line === 'number' && Number.isInteger(body.line) && body.line > 0 ? body.line : undefined;
      try {
        return sendJson(res, 200, { opened: await openInEditor(real, line) });
      } catch (e) {
        throw new HttpError(500, `Could not open the editor: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (parts[0] === 'decisions') {
      const decisions = new DecisionStore(store);
      if (method === 'GET' && parts.length === 1) return sendJson(res, 200, await decisions.list());
      if (method === 'POST' && parts.length === 1) {
        const body = await readJsonBody(req);
        const decision = body.decision;
        if (decision !== 'approved' && decision !== 'rejected') throw new HttpError(400, 'decision must be "approved" or "rejected"');
        const sessionId = typeof body.sessionId === 'string' && /^[\w-]+$/.test(body.sessionId) ? body.sessionId : undefined;
        // The decision is bound to the change set as it is now, computed here rather than trusted from the client.
        const report = sessionId ? (await store.get(sessionId))?.latestReport : await analyze({ root, cache });
        if (!report?.fingerprint) throw new HttpError(409, 'Nothing to review: there is no analysis with changes.');
        if (typeof body.fingerprint === 'string' && body.fingerprint !== report.fingerprint) {
          throw new HttpError(409, 'The changes have moved on since you opened this analysis. Review again before deciding.');
        }
        const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : '';
        const saved = await decisions.add({
          decision,
          fingerprint: report.fingerprint,
          ...(sessionId ? { sessionId } : {}),
          ...(note ? { note } : {}),
          filesChanged: report.summary.filesChanged,
          highestSeverity: report.summary.highestSeverity,
        });
        broadcast('decisions');
        return sendJson(res, 201, saved);
      }
    }

    if (parts[0] === 'sessions') {
      if (method === 'GET' && parts.length === 1) {
        const sessions = await store.list();
        const items: SessionListItem[] = sessions.map((s) => ({
          id: s.id,
          startedAt: s.startedAt,
          ...(s.endedAt ? { endedAt: s.endedAt } : {}),
          ...(s.intent ? { intent: s.intent } : {}),
          ownedByUi: monitors.has(s.id),
          eventCount: s.events.length,
          ...(s.latestReport ? { summary: s.latestReport.summary } : {}),
        }));
        return sendJson(res, 200, items);
      }
      if (method === 'POST' && parts.length === 1) {
        const body = await readJsonBody(req);
        const request = typeof body.intent === 'string' ? body.intent.trim() : '';
        const monitor = await startMonitor({
          root,
          ...(request ? { intent: { request, source: 'ui' } } : {}),
          onAnalysis: (_r, s) => broadcast('session', { id: s.id }),
        });
        monitors.set(monitor.session.id, monitor);
        void monitor.analyzeNow();
        return sendJson(res, 201, monitor.session);
      }
      const id = parts[1];
      if (!id || !/^[\w-]+$/.test(id)) throw new HttpError(400, 'Invalid session id');
      if (method === 'GET' && parts.length === 2) {
        const s = await store.get(id);
        if (!s) throw new HttpError(404, 'Session not found');
        return sendJson(res, 200, s);
      }
      if (method === 'GET' && parts[2] === 'report.md') {
        const s = await store.get(id);
        if (!s?.latestReport) throw new HttpError(404, 'No report');
        res.writeHead(200, {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="ratel-${id}.md"`,
        });
        res.end(toMarkdown(s.latestReport));
        return;
      }
      if (method === 'POST' && parts[2] === 'stop') {
        await readJsonBody(req);
        const monitor = monitors.get(id);
        if (!monitor) throw new HttpError(409, 'This session is monitored by another process (CLI or MCP) and must be stopped there.');
        monitors.delete(id);
        const s = await monitor.stop();
        broadcast('sessions');
        return sendJson(res, 200, s);
      }
    }

    throw new HttpError(404, 'Not found');
  }

  async function serveStatic(res: http.ServerResponse, pathname: string): Promise<void> {
    if (!staticDir || !existsSync(staticDir)) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Ratel UI is not built. Run "npm run build" in the Ratel repository.');
      return;
    }
    let rel = '';
    try {
      rel = path.posix.normalize(decodeURIComponent(pathname)).replace(/^\/+/, '');
    } catch {
      // malformed escape: serve the app shell
    }
    let file = path.join(staticDir, rel);
    if (rel === '' || rel.includes('\\') || !isInside(staticDir, file) || !existsSync(file) || (await fs.stat(file)).isDirectory()) {
      file = path.join(staticDir, 'index.html'); // SPA fallback
    }
    const body = await fs.readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(body);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    // DNS-rebinding protection: only answer to our own host names.
    if (!allowedHosts().has(req.headers.host ?? '')) {
      res.writeHead(403).end('Forbidden host');
      return;
    }
    const handler = url.pathname.startsWith('/api/') ? api(req, res, url) : serveStatic(res, url.pathname);
    handler.catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) sendJson(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, HOST, () => resolve());
    });
  } catch (e) {
    // Release everything created above, or the watchers keep the process alive (e.g. port in use).
    clearInterval(keepAlive);
    await project?.close();
    throw e;
  }
  port = (server.address() as { port: number }).port;

  return {
    url: `http://localhost:${port}`,
    port,
    get root() {
      return project?.root ?? null;
    },
    openProject: (p: string) => switchProject(absolutePath(p)),
    async close() {
      clearInterval(keepAlive);
      for (const c of clients) c.end();
      await project?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
    },
  };
}
