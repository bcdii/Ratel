import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createRepo, type Fixture } from '../../core/test/helpers.js';
import { startUiServer, type UiServer } from '../src/index.js';

const FILES = {
  'src/a.ts': 'export function a(x: number): number {\n  return x;\n}\n',
  'src/b.ts': "import { a } from './a.js';\nexport const b = () => a(1);\n",
};

let fx: Fixture | undefined;
let ui: UiServer | undefined;
let configDir: string | undefined;
const cfg = () => (configDir ??= mkdtempSync(path.join(tmpdir(), 'ratel-cfg-')));
const extra: Fixture[] = [];
afterEach(async () => {
  await ui?.close();
  fx?.cleanup();
  for (const f of extra.splice(0)) f.cleanup();
  if (configDir) rmSync(configDir, { recursive: true, force: true });
  fx = ui = configDir = undefined;
});

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function raw(port: number, pathname: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    }).on('error', reject);
  });
}

describe('UI server', () => {
  it('serves project, live analysis, patches and sessions', async () => {
    fx = createRepo(FILES);
    fx.write('src/a.ts', 'export function a(x: string): string {\n  return x;\n}\n');
    fx.write('src/new.ts', 'export const n = 1;\n');
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });

    const project = (await (await fetch(`${ui.url}/api/project`)).json()) as { name: string; files?: unknown };
    expect(project.files).toBeUndefined();

    const live = (await (await fetch(`${ui.url}/api/live`)).json()) as { summary: { filesChanged: number }; impact: { direct: { path: string }[] } };
    expect(live.summary.filesChanged).toBe(2);
    expect(live.impact.direct.map((d) => d.path)).toEqual(['src/b.ts']);

    const patch = await (await fetch(`${ui.url}/api/patch?file=src/a.ts&status=modified`)).text();
    expect(patch).toContain('+export function a(x: string): string {');
    const untracked = await (await fetch(`${ui.url}/api/patch?file=src/new.ts&status=added&untracked=1`)).text();
    expect(untracked).toContain('+export const n = 1;');
    expect((await fetch(`${ui.url}/api/patch?file=../../etc/passwd`)).status).toBe(400);
    for (const bad of ['..%5C..%5Cetc%5Cpasswd', 'C:%5CWindows%5Cwin.ini', '%2Fetc%2Fpasswd']) {
      expect((await fetch(`${ui.url}/api/patch?file=${bad}`)).status).toBe(400);
    }

    const created = await fetch(`${ui.url}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: 'mudar a' }) });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string; events: { type: string }[] };
    expect(session.events.map((e) => e.type)).toContain('preexisting.changes');

    const list = (await (await fetch(`${ui.url}/api/sessions`)).json()) as { id: string; ownedByUi: boolean }[];
    expect(list).toEqual([expect.objectContaining({ id: session.id, ownedByUi: true })]);

    const stopped = await fetch(`${ui.url}/api/sessions/${session.id}/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(((await stopped.json()) as { endedAt?: string }).endedAt).toBeDefined();
  });

  it('records review decisions bound to the current change set', async () => {
    fx = createRepo(FILES);
    fx.write('src/a.ts', 'export function a(x: string): string {\n  return x;\n}\n');
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    const live = (await (await fetch(`${ui.url}/api/live`)).json()) as { fingerprint: string };
    const ok = await post(`${ui.url}/api/decisions`, { decision: 'approved', fingerprint: live.fingerprint });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ decision: 'approved', fingerprint: live.fingerprint, filesChanged: 1 });

    fx.write('src/a.ts', 'export function a(x: string): string {\n  return x + x;\n}\n');
    expect((await post(`${ui.url}/api/decisions`, { decision: 'approved', fingerprint: live.fingerprint })).status).toBe(409);
    expect((await post(`${ui.url}/api/decisions`, { decision: 'maybe' })).status).toBe(400);
    const list = (await (await fetch(`${ui.url}/api/decisions`)).json()) as unknown[];
    expect(list).toHaveLength(1);
  });

  it('refuses to open files outside the project', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    expect((await post(`${ui.url}/api/open-file`, { file: '../../etc/passwd' })).status).toBe(400);
    expect((await post(`${ui.url}/api/open-file`, { file: 'src/missing.ts' })).status).toBe(404);
  });

  it('rejects foreign hosts and non-JSON writes', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    expect(await raw(ui.port, '/api/project', 'evil.example.com')).toBe(403);
    expect(await raw(ui.port, '/api/project', `localhost:${ui.port}`)).toBe(200);
    const form = await fetch(`${ui.url}/api/sessions`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' });
    expect(form.status).toBe(415);
  });

  it('lets the process exit when the port is taken (no leaked watchers)', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    const entry = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js')).href;
    const script = `import { startUiServer } from ${JSON.stringify(entry)};
      try { await startUiServer({ root: ${JSON.stringify(fx.root)}, port: ${ui.port}, staticDir: '/x' }); }
      catch (e) { console.log(e.code); }`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, RATEL_CONFIG_DIR: cfg() } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => (child.kill(), resolve(null)), 8000);
      child.on('exit', (c) => (clearTimeout(timer), resolve(c)));
    });
    expect(out.trim()).toBe('EADDRINUSE');
    expect(code).toBe(0); // null would mean it hung and had to be killed
  });

  it('switches project at runtime and remembers recent projects', async () => {
    fx = createRepo(FILES);
    const other = createRepo({ 'package.json': JSON.stringify({ name: 'other-app' }), 'src/x.ts': 'export const x = 1;\n' });
    extra.push(other);
    other.write('src/x.ts', 'export const x = 2;\n');
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });

    // a session running in the first project is stopped when switching away
    await post(`${ui.url}/api/sessions`, { intent: 'first' });

    const opened = await post(`${ui.url}/api/project/open`, { path: path.join(other.root, 'src') });
    expect(opened.status).toBe(200);
    expect(((await opened.json()) as { root: string }).root).toBe(realpathSync.native(other.root));
    expect(ui.root).toBe(realpathSync.native(other.root));

    const project = (await (await fetch(`${ui.url}/api/project`)).json()) as { name: string };
    expect(project.name).toBe('other-app');
    const live = (await (await fetch(`${ui.url}/api/live`)).json()) as { changes: { path: string }[] };
    expect(live.changes.map((c) => c.path)).toEqual(['src/x.ts']);
    expect(await (await fetch(`${ui.url}/api/sessions`)).json()).toEqual([]);

    const recent = (await (await fetch(`${ui.url}/api/projects/recent`)).json()) as { root: string; name: string }[];
    expect(recent.map((r) => r.name)).toEqual(['other-app', path.basename(fx.root)]);
  });

  it('rejects folders that are missing, relative or not git repositories', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    const plain = mkdtempSync(path.join(tmpdir(), 'ratel-plain-'));
    try {
      const notGit = await post(`${ui.url}/api/project/open`, { path: plain });
      expect(notGit.status).toBe(422);
      expect(((await notGit.json()) as { error: string }).error).toContain('git init');
      expect((await post(`${ui.url}/api/project/open`, { path: path.join(plain, 'missing') })).status).toBe(404);
      expect((await post(`${ui.url}/api/project/open`, { path: 'relative/dir' })).status).toBe(400);
      expect(ui.root).toBe(realpathSync.native(fx.root)); // unchanged
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('lists folders, marking git repositories first and hiding dot folders', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ root: fx.root, port: 0, staticDir: '/nonexistent', configDir: cfg() });
    const base = mkdtempSync(path.join(tmpdir(), 'ratel-list-'));
    try {
      for (const d of ['beta', 'alpha', '.hidden', 'node_modules', 'repo/.git']) mkdirSync(path.join(base, d), { recursive: true });
      const listing = (await (await fetch(`${ui.url}/api/fs/list?path=${encodeURIComponent(base)}`)).json()) as {
        parent: string;
        entries: { name: string; isGitRepo: boolean }[];
      };
      expect(listing.entries).toEqual([
        expect.objectContaining({ name: 'repo', isGitRepo: true }),
        expect.objectContaining({ name: 'alpha', isGitRepo: false }),
        expect.objectContaining({ name: 'beta', isGitRepo: false }),
      ]);
      expect(listing.parent).toBe(path.dirname(base));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('starts with no project until one is opened', async () => {
    fx = createRepo(FILES);
    ui = await startUiServer({ port: 0, staticDir: '/nonexistent', configDir: cfg() });
    expect(ui.root).toBeNull();
    expect(await (await fetch(`${ui.url}/api/project`)).json()).toBeNull();
    const live = await fetch(`${ui.url}/api/live`);
    expect(live.status).toBe(409);
    expect((await fetch(`${ui.url}/api/sessions`)).status).toBe(409);
    // folder browsing and recents work before any project is open
    expect((await fetch(`${ui.url}/api/fs/list`)).status).toBe(200);
    expect(await (await fetch(`${ui.url}/api/projects/recent`)).json()).toEqual([]);

    expect((await post(`${ui.url}/api/project/open`, { path: fx.root })).status).toBe(200);
    expect(ui.root).toBe(realpathSync.native(fx.root));
    expect(((await (await fetch(`${ui.url}/api/live`)).json()) as { summary: unknown }).summary).toBeDefined();
  });

  it('reopens the most recent project that still exists when asked to', async () => {
    fx = createRepo(FILES);
    const gone = path.join(tmpdir(), 'ratel-missing-project');
    writeFileSync(
      path.join(cfg(), 'recent.json'),
      JSON.stringify([
        { root: gone, name: 'gone', openedAt: '2026-01-02T00:00:00.000Z' },
        { root: fx.root, name: 'demo', openedAt: '2026-01-01T00:00:00.000Z' },
      ]),
    );
    ui = await startUiServer({ port: 0, staticDir: '/nonexistent', configDir: cfg(), restoreLast: true });
    expect(ui.root).toBe(realpathSync.native(fx.root));
    await ui.close();

    // without restoreLast it still starts empty
    ui = await startUiServer({ port: 0, staticDir: '/nonexistent', configDir: cfg() });
    expect(ui.root).toBeNull();
  });
});
