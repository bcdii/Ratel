#!/usr/bin/env node
// Installs Ratel the way a user would and checks that it runs: `node scripts/smoke-test.mjs`
//
// Packs every publishable package, installs the tarballs into an empty folder, then uses the installed
// `ratel` and `ratel-mcp` commands against a throwaway git repository. Run after `npm run build`.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const work = mkdtempSync(path.join(os.tmpdir(), 'ratel-smoke-'));
const tarballs = path.join(work, 'tarballs');
const app = path.join(work, 'app');
const project = path.join(work, 'project');

function sh(cmd, args, cwd) {
  // npm and the installed bin shims are .cmd files on Windows, which only start through a shell.
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: isWindows });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status})\n${res.stdout}\n${res.stderr}`);
  }
  return res.stdout;
}

function step(name) {
  console.log(`\n▸ ${name}`);
}

async function main() {
  step('pack');
  mkdirSync(tarballs);
  for (const pkg of ['core', 'ui', 'server', 'cli', 'mcp']) sh('npm', ['pack', '--silent', '--pack-destination', tarballs], path.join(repo, 'packages', pkg));
  const files = readdirSync(tarballs).map((f) => path.join(tarballs, f));
  console.log(files.map((f) => `  ${path.basename(f)}`).join('\n'));

  step('install into an empty folder');
  mkdirSync(app);
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'smoke', private: true }));
  sh('npm', ['install', '--no-audit', '--no-fund', '--silent', ...files], app);

  step('create a project with a breaking change');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  const git = (...args) => sh('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', ...args], project);
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(project, 'src/price.ts'), 'export function price(a: number) {\n  return a;\n}\n');
  writeFileSync(path.join(project, 'src/cart.ts'), "import { price } from './price.js';\nexport const total = price(1);\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  writeFileSync(path.join(project, 'src/price.ts'), 'export function price(a: number, b: number) {\n  return a + b;\n}\n');

  const bin = (name) => path.join(app, 'node_modules', '.bin', isWindows ? `${name}.cmd` : name);

  step('ratel --version and analyze');
  console.log(`  ${sh(bin('ratel'), ['--version'], project).trim()}`);
  const report = JSON.parse(sh(bin('ratel'), ['analyze', '.', '--format', 'json'], project));
  const signature = report.risks.find((r) => r.rule === 'contract.changed-signature');
  if (signature?.severity !== 'high') throw new Error(`expected a high signature risk, got ${JSON.stringify(report.risks.map((r) => [r.rule, r.severity]))}`);
  if (!report.impact.direct.some((d) => d.path === 'src/cart.ts')) throw new Error('expected src/cart.ts to be impacted');
  console.log(`  ${report.summary.filesChanged} file(s) changed, ${report.risks.length} risk(s), src/cart.ts impacted`);

  step('ratel ui serves the interface and the API');
  const port = 4600 + Math.floor(Math.random() * 300);
  const ui = spawn(bin('ratel'), ['ui', project, '--no-open', '--port', String(port)], { shell: isWindows, stdio: 'ignore' });
  try {
    let page;
    for (let i = 0; i < 60 && !page; i++) {
      await new Promise((r) => setTimeout(r, 250));
      page = await fetch(`http://127.0.0.1:${port}/`, { headers: { host: `localhost:${port}` } }).catch(() => undefined);
    }
    if (!page?.ok || !(await page.text()).includes('<div id="root">')) throw new Error('the interface did not load');
    const api = await (await fetch(`http://127.0.0.1:${port}/api/project`, { headers: { host: `localhost:${port}` } })).json();
    if (path.basename(api.root) !== path.basename(project)) throw new Error(`unexpected project root ${api.root}`);
    console.log(`  interface and /api/project OK (${api.root})`);
  } finally {
    if (isWindows) spawnSync('taskkill', ['/pid', String(ui.pid), '/t', '/f'], { stdio: 'ignore' });
    else ui.kill();
  }

  step('ratel-mcp answers the MCP handshake');
  const mcp = spawn(bin('ratel-mcp'), ['--root', project], { shell: isWindows, stdio: ['pipe', 'pipe', 'ignore'] });
  const reply = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('no MCP reply within 20s')), 20_000);
    mcp.stdout.on('data', (d) => {
      out += d;
      if (out.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(out.split('\n')[0]));
      }
    });
    mcp.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } })}\n`,
    );
  });
  if (isWindows) spawnSync('taskkill', ['/pid', String(mcp.pid), '/t', '/f'], { stdio: 'ignore' });
  else mcp.kill();
  if (reply.result?.serverInfo?.name !== 'ratel') throw new Error(`unexpected MCP reply ${JSON.stringify(reply)}`);
  console.log(`  server ${reply.result.serverInfo.name} ${reply.result.serverInfo.version}`);

  console.log('\n✓ Ratel installs and runs on', process.platform);
}

main()
  .catch((e) => {
    console.error(`\n✗ ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      // Windows may still hold a handle for a moment; the temp folder is cleaned by the OS later.
    }
  });
