#!/usr/bin/env node
// Development runner: `npm run dev [-- <project path>]`
//
//   [tsc] tsc -b --watch      recompiles core/server/cli/mcp on save
//   [api] node --watch ...    Ratel API for the project, restarts when compiled code changes
//   [ui]  vite                web UI with hot reload, proxying /api to the API above
//
// No extra dependencies: only Node, TypeScript and Vite already in the repo.
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const invokedFrom = process.env.INIT_CWD ?? process.cwd();
// Without an argument the app starts empty and asks for a project in the interface.
const project = process.argv[2] ? path.resolve(invokedFrom, process.argv[2]) : undefined;

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const TAGS = { tsc: paint('34', '[tsc]'), api: paint('33', '[api]'), ui: paint('35', '[ui] ') };

const tscBin = path.join(repo, 'node_modules/typescript/bin/tsc');
const viteBin = path.join(repo, 'node_modules/vite/bin/vite.js');
const cliEntry = path.join(repo, 'packages/cli/dist/index.js');

function freePort(start) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(freePort(start + 1)));
    srv.listen(start, '127.0.0.1', () => srv.close(() => resolve(start)));
  });
}

const children = [];

function run(name, args, options = {}) {
  const child = spawn(process.execPath, args, {
    cwd: options.cwd ?? repo,
    env: { ...process.env, ...options.env, ...(color ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = (stream, out) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const plain = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
        if (!plain || (options.filter && !options.filter(plain))) continue;
        out.write(`${TAGS[name]} ${line}\n`);
      }
    });
  };
  prefix(child.stdout, process.stdout);
  prefix(child.stderr, process.stderr);
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      process.stderr.write(`${TAGS[name]} exited (${signal ?? code}). Stopping dev.\n`);
      shutdown(1);
    }
  });
  children.push(child);
  return child;
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGINT');
  setTimeout(() => process.exit(code), 800).unref();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// 1. Initial build so the API has something to run.
process.stdout.write(`${TAGS.tsc} initial build…\n`);
const initial = spawnSync(process.execPath, [tscBin, '-b'], { cwd: repo, stdio: 'inherit' });
if (initial.status !== 0) {
  process.stderr.write(`${TAGS.tsc} build failed; fix the errors above and run again.\n`);
  process.exit(1);
}

const apiPort = await freePort(4419);

process.stdout.write(
  `\n${paint('1', 'Ratel dev')}\n` +
    `  project  ${project ?? '(nenhum: escolha na interface)'}\n` +
    `  api      http://localhost:${apiPort}\n` +
    `  ui       (Vite prints the URL below and opens the browser)\n` +
    `  Ctrl+C to stop everything\n\n`,
);

// 2. Recompile on save (only errors and the summary line are shown).
// Per-file watching misses edits on some volumes (e.g. exFAT external drives);
// watching parent directories is reliable there and fine everywhere else.
run('tsc', [tscBin, '-b', '--watch', '--preserveWatchOutput', '--watchFile', 'useFsEventsOnParentDirectory'], {
  filter: (l) => /error|Found \d+ error/i.test(l) && !/Found 0 errors/.test(l),
});

// 3. API server, restarted by Node when compiled output changes.
run(
  'api',
  [
    ...['core', 'server', 'cli'].map((p) => `--watch-path=${path.join(repo, 'packages', p, 'dist')}`),
    cliEntry,
    'ui',
    ...(project ? [project] : []),
    '--no-open',
    '--port',
    String(apiPort),
  ],
  { filter: (l) => !/^Restarting|^Completed running/.test(l) },
);

// 4. Vite dev server with hot reload.
run('ui', [viteBin, '--open'], { cwd: path.join(repo, 'packages/ui'), env: { RATEL_API_PORT: String(apiPort) } });
