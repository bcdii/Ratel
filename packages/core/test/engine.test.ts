import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyze } from '../src/engine.js';
import { startMonitor } from '../src/monitor.js';
import { toMarkdown, toText } from '../src/reporting.js';
import { scanProject } from '../src/scanner.js';
import { SessionStore } from '../src/session.js';
import type { AnalysisReport } from '../src/types.js';
import { createRepo, type Fixture } from './helpers.js';

const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' }, devDependencies: { vitest: '^3.0.0' } }, null, 2),
  'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
  'src/math.ts': 'export function sum(a: number, b: number): number {\n  return a + b;\n}\nexport const PI = 3.14;\n',
  'src/calc.ts': "import { sum } from './math.js';\nexport function double(n: number) {\n  return sum(n, n);\n}\n",
  'src/ui/app.tsx': "import { double } from '@/calc';\nexport function App() {\n  return double(2);\n}\n",
  'src/auth/login.ts': 'export function login(user: string): boolean {\n  return user.length > 0;\n}\n',
  'README.md': '# demo\n',
};

let fx: Fixture | undefined;
afterEach(() => {
  fx?.cleanup();
  fx = undefined;
});

const rules = (r: AnalysisReport) => r.risks.map((x) => x.rule);

describe('scanProject', () => {
  it('detects structure and technologies', async () => {
    fx = createRepo({ ...BASE_FILES, 'yarn.lock': '' });
    const info = await scanProject(path.join(fx.root, 'src'));
    expect(info.root).toBe(realpathSync.native(fx.root));
    expect(info.name).toBe('demo');
    expect(info.isGitRepo).toBe(true);
    expect(info.branch).toBe('main');
    expect(info.packageManager).toBe('yarn');
    expect(info.technologies).toEqual(expect.arrayContaining(['TypeScript', 'React', 'Vitest']));
    expect(info.sourceFileCount).toBe(4);
  });
});

describe('analyze', () => {
  it('reports nothing for a clean tree', async () => {
    fx = createRepo(BASE_FILES);
    const r = await analyze({ root: fx.root });
    expect(r.summary.filesChanged).toBe(0);
    expect(r.risks).toEqual([]);
  });

  it('follows contract changes through direct and transitive dependents', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('src/math.ts', 'export function sum(a: number, b: number, c = 0): number {\n  return a + b + c;\n}\n');
    const r = await analyze({ root: fx.root });

    expect(r.changes).toEqual([{ path: 'src/math.ts', status: 'modified', additions: 2, deletions: 3, modifiedAt: expect.any(String) }]);
    expect(r.contracts.map((c) => `${c.change}:${c.symbol}`).sort()).toEqual(['changed:sum', 'removed:PI']);
    expect(r.impact.direct.map((f) => f.path)).toEqual(['src/calc.ts']);
    expect(r.impact.transitive).toEqual([{ path: 'src/ui/app.tsx', distance: 2, via: ['src/math.ts', 'src/calc.ts', 'src/ui/app.tsx'] }]);

    const removed = r.risks.find((x) => x.rule === 'contract.removed-export');
    expect(removed?.severity).toBe('high');
    expect(removed?.files).toContain('src/calc.ts');
    expect(rules(r)).toContain('contract.changed-signature');
    expect(rules(r)).toContain('tests.missing');
  });

  it('rates an incompatible signature change by whether anything imports it', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('src/math.ts', 'export function sum(a: number, b: number, c: number): number {\n  return a + b + c;\n}\nexport const PI = 3.14;\n');
    fx.write('src/auth/login.ts', 'export function login(user: string, pass: string): boolean {\n  return user.length > 0 && pass.length > 0;\n}\n');
    const r = await analyze({ root: fx.root });
    const sig = (symbol: string) => r.risks.find((x) => x.rule === 'contract.changed-signature' && x.title.endsWith(symbol));
    expect(sig('sum')?.severity).toBe('high');
    expect(sig('login')?.severity).toBe('medium');
  });

  it('flags imports left pointing at a deleted or renamed file', async () => {
    fx = createRepo(BASE_FILES);
    fx.git('mv', 'src/math.ts', 'src/arith.ts');
    const r = await analyze({ root: fx.root });
    expect(r.changes[0]).toMatchObject({ path: 'src/arith.ts', oldPath: 'src/math.ts', status: 'renamed' });
    const dangling = r.risks.find((x) => x.rule === 'dependency.dangling-import');
    expect(dangling?.severity).toBe('high');
    expect(dangling?.files).toEqual(['src/math.ts', 'src/calc.ts']);
    expect(r.impact.direct.map((f) => f.path)).toContain('src/calc.ts');
  });

  it('flags new unresolved imports', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('src/auth/login.ts', "import { hash } from './crypto';\nexport function login(user: string): boolean {\n  return !!hash(user);\n}\n");
    const r = await analyze({ root: fx.root });
    const risk = r.risks.find((x) => x.rule === 'dependency.unresolved-import');
    expect(risk?.evidence[0]).toMatchObject({ file: 'src/auth/login.ts', line: 1 });
  });

  it('protects against sensitive files, secrets and install scripts', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('.env', 'DB_PASSWORD=hunter2\n');
    fx.write('src/config.ts', "export const apiKey = 'sk-abcdefghijklmnopqrstuvwxyz123456';\n");
    const pkg = JSON.parse(BASE_FILES['package.json']);
    pkg.dependencies['left-pad'] = '1.3.0';
    pkg.scripts = { postinstall: 'node ./setup.js' };
    fx.write('package.json', JSON.stringify(pkg, null, 2));

    const r = await analyze({ root: fx.root });
    expect(r.risks[0]?.severity).toBe('critical');
    expect(rules(r)).toEqual(expect.arrayContaining(['security.sensitive-file', 'security.secret-pattern', 'manifest.install-script', 'manifest.dependency-changed']));
    const secret = r.risks.find((x) => x.rule === 'security.secret-pattern');
    expect(secret?.evidence[0]?.detail).not.toContain('abcdefghijklmnop'); // redacted
  });

  it('finds unquoted and provider-specific secrets and never repeats them in evidence', async () => {
    fx = createRepo(BASE_FILES);
    // Built from parts so the fixtures do not look like real keys to secret scanners.
    const stripeKey = ['sk', 'live', '51Hx9QbJ2eZvKYlo2C8fT3uWq'].join('_');
    const npmToken = ['npm', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
    fx.write('.env.local', `STRIPE_SECRET_KEY=${stripeKey}\nDB_PASSWORD=hunter2\nAPI_URL=https://api.example.com\nAPI_TOKEN=\${VAULT_TOKEN}\n`);
    fx.write('deploy.yml', `env:\n  NPM_TOKEN: ${npmToken}\n`);
    fx.write('src/client.ts', 'export const config = { token: readToken(), password: input.value };\n');
    const r = await analyze({ root: fx.root });
    const secrets = r.risks.filter((x) => x.rule === 'security.secret-pattern');
    const byFile = (f: string) => secrets.find((x) => x.files[0] === f)?.evidence ?? [];

    expect(byFile('.env.local').map((e) => e.line)).toEqual([1, 2]);
    expect(byFile('deploy.yml')).toHaveLength(1);
    expect(byFile('src/client.ts')).toHaveLength(0); // code reading a value is not a secret
    const details = secrets.flatMap((x) => x.evidence.map((e) => e.detail)).join('\n');
    for (const leaked of ['51Hx9QbJ2eZvKYlo2C8fT3', 'hunter2', 'abcdefghijklmnopqrstuvwxyz']) expect(details).not.toContain(leaked);
  });

  it('compares changes against the task intent', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('src/auth/login.ts', 'export function login(user: string, password: string): boolean {\n  return user.length > 0 && password.length >= 8;\n}\n');
    fx.write('src/auth/session.ts', "import { login } from './login.js';\nexport const start = () => login('a', 'b');\n");
    fx.write('src/math.ts', BASE_FILES['src/math.ts'].replace('a + b', 'b + a'));
    const r = await analyze({ root: fx.root, intent: { request: 'Adicionar validação de senha (password) no login' } });

    const verdict = Object.fromEntries((r.scope ?? []).map((s) => [s.file, s.verdict]));
    expect(verdict['src/auth/login.ts']).toBe('in-scope');
    expect(verdict['src/auth/session.ts']).toBe('in-scope'); // "login" appears in its added lines
    expect(verdict['src/math.ts']).toBe('unrelated');
    expect(r.risks.find((x) => x.rule === 'scope.unrelated-change')?.files).toEqual(['src/math.ts']);
  });

  it('bridges Portuguese intents and English code identifiers', async () => {
    fx = createRepo({
      ...BASE_FILES,
      'src/auth/validate.ts': 'export function validatePassword(pw: string): boolean {\n  return pw.length >= 6;\n}\n',
      'src/auth/signup.ts': "import { validatePassword } from './validate.js';\nexport const signup = (pw: string) => validatePassword(pw);\n",
    });
    fx.write('src/auth/validate.ts', 'export function validatePassword(pw: string): boolean {\n  return pw.length >= 8;\n}\n');
    fx.write('src/auth/signup.ts', "import { validatePassword } from './validate.js';\nexport const signup = (pw: string) => validatePassword(pw.trim());\n");
    fx.write('src/math.ts', 'export function sum(a: number): number {\n  return a;\n}\n');
    const r = await analyze({ root: fx.root, intent: { request: 'Exigir senha com no mínimo 8 caracteres no cadastro' } });
    const verdict = Object.fromEntries((r.scope ?? []).map((s) => [s.file, s.verdict]));
    expect(verdict).toEqual({ 'src/auth/signup.ts': 'in-scope', 'src/auth/validate.ts': 'in-scope', 'src/math.ts': 'unrelated' });
  });

  it('works in a repository without commits', async () => {
    fx = createRepo(BASE_FILES, { commit: false });
    const r = await analyze({ root: fx.root });
    expect(r.base).toBeNull();
    expect(r.summary.filesChanged).toBe(Object.keys(BASE_FILES).length);
    expect(r.changes.every((c) => c.status === 'added')).toBe(true);
  });

  it('renders markdown and text reports', async () => {
    fx = createRepo(BASE_FILES);
    fx.write('src/math.ts', 'export function sum(a: number): number {\n  return a;\n}\n');
    const r = await analyze({ root: fx.root });
    const md = toMarkdown(r);
    expect(md).toContain('# Ratel report — demo');
    expect(md).toContain('## Risks');
    expect(md).toContain('`sum`');
    const text = toText(r, { color: false });
    expect(text).toContain('src/calc.ts');
    expect(text).not.toContain('\x1b[');
  });
});

describe('startMonitor', () => {
  it('creates a session, re-analyses on file changes and persists it', async () => {
    fx = createRepo(BASE_FILES);
    const reports: AnalysisReport[] = [];
    const monitor = await startMonitor({
      root: fx.root,
      debounceMs: 100,
      intent: { request: 'change sum', source: 'test' },
      onAnalysis: (r) => reports.push(r),
    });
    await new Promise((r) => setTimeout(r, 200));
    fx.write('src/math.ts', 'export function sum(a: number): number {\n  return a;\n}\n');

    const deadline = Date.now() + 10_000;
    while (!reports.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const session = await monitor.stop();

    expect(reports.at(-1)?.summary.filesChanged).toBe(1);
    expect(session.events.map((e) => e.type)).toEqual(expect.arrayContaining(['session.started', 'intent.set', 'fs.change', 'analysis.completed', 'session.stopped']));
    expect(existsSync(path.join(fx.root, '.ratel/.gitignore'))).toBe(true);
    expect(readFileSync(path.join(fx.root, '.ratel/.gitignore'), 'utf8')).toBe('*\n');

    const stored = await new SessionStore(monitor.store.projectRoot).list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.latestReport?.summary.filesChanged).toBe(1);

    // the .ratel folder itself must never show up as a change
    const after = await analyze({ root: fx.root });
    expect(after.changes.map((c) => c.path)).toEqual(['src/math.ts']);
  });
});
