#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  analyze,
  AnalysisError,
  buildDependencyGraph,
  dependenciesOf,
  dependentsOf,
  isSeverity,
  listProjectFiles,
  painter,
  resolveProjectRoot,
  scanProject,
  SessionStore,
  severityBadge,
  severityRank,
  startMonitor,
  toJSON,
  toMarkdown,
  toText,
  topHubs,
  traceImpact,
  type AnalysisReport,
  type ChangeIntent,
} from '@ratel-dev/core';
import { startUiServer } from '@ratel-dev/server';

const VERSION = '0.1.5';
const DEFAULT_UI_PORT = 4319;
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = painter(Boolean(color));

const HELP = `${paint('bold', 'ratel')} — change impact analysis, local-first

${paint('bold', 'Usage')}
  ratel scan     [path]                      Project structure, technologies and dependency graph
  ratel analyze  [path] [options]            Analyse current changes against a base revision
  ratel deps     <file> [path]               Dependencies and dependents of a file
  ratel watch    [path] [--intent <text>]    Start a monitored change session
  ratel sessions [path]                      List change sessions
  ratel report   <sessionId> [path]          Latest report of a session
  ratel ui       [path] [--port n] [--no-open] [--empty]  Open the web interface (local only; default port 4319, or next free).
                                                Without a path, reopens the last project; --empty starts with none.

${paint('bold', 'Analyze options')}
  --base <rev>        Revision to compare against (default: HEAD)
  --intent <text>     Task intent, used to flag possibly out-of-scope changes
  --format <fmt>      text | md | json (default: text)
  --out <file>        Write the report to a file instead of stdout
  --fail-on <sev>     Exit with code 2 if any risk >= severity (info|low|medium|high|critical)
  --depth <n>         Max transitive impact depth (default: 10)

${paint('bold', 'Global')}
  -h, --help          Show help
  -v, --version       Show version
`;

type Format = 'text' | 'md' | 'json';

function render(report: AnalysisReport, format: Format): string {
  if (format === 'json') return toJSON(report);
  if (format === 'md') return toMarkdown(report);
  return toText(report, { color: Boolean(color) });
}

function parseFormat(v: string | undefined): Format {
  const f = v ?? 'text';
  if (f === 'text' || f === 'md' || f === 'json') return f;
  if (f === 'markdown') return 'md';
  throw new UsageError(`Unknown format: ${f}`);
}

class UsageError extends Error {}

async function output(text: string, out: string | undefined): Promise<void> {
  if (out) {
    await fs.writeFile(out, text.endsWith('\n') ? text : `${text}\n`);
    process.stderr.write(`${paint('gray', 'report written to')} ${out}\n`);
  } else {
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  }
}

function intentFrom(text: string | undefined): ChangeIntent | undefined {
  return text ? { request: text, source: 'cli' } : undefined;
}

async function cmdScan(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  const info = await scanProject(positionals[0] ?? '.');
  const graph = await buildDependencyGraph(info.root, info.files);
  const externals = new Map<string, number>();
  for (const pkgs of Object.values(graph.external)) for (const p of pkgs) externals.set(p, (externals.get(p) ?? 0) + 1);

  if (values.json) {
    const { files: _files, ...rest } = info;
    await output(
      JSON.stringify(
        {
          ...rest,
          graph: { nodes: graph.nodes.length, edges: graph.edges.length, unresolved: graph.unresolved },
          hubs: topHubs(graph),
          externalPackages: Object.fromEntries([...externals].sort((a, b) => b[1] - a[1])),
        },
        null,
        2,
      ),
      undefined,
    );
    return 0;
  }

  const lines = [
    `${paint('bold', info.name)} ${paint('gray', info.root)}`,
    `  git           ${info.isGitRepo ? `${info.branch ?? 'detached'} @ ${info.head?.slice(0, 8) ?? '(no commits)'}` : paint('yellow', 'not a git repository')}`,
    `  technologies  ${info.technologies.join(', ') || '—'}`,
    `  package mgr   ${info.packageManager ?? '—'}`,
    `  files         ${info.fileCount} (${info.sourceFileCount} JS/TS source)`,
    `  graph         ${graph.edges.length} internal imports, ${externals.size} external packages, ${graph.unresolved.length} unresolved`,
    '',
    paint('bold', 'Most depended-on files'),
    ...topHubs(graph).map((h) => `  ${String(h.dependents).padStart(4)}  ${h.file}`),
  ];
  if (graph.unresolved.length) {
    lines.push('', paint('bold', 'Unresolved imports'));
    for (const u of graph.unresolved.slice(0, 20)) lines.push(`  ${u.from} ${paint('gray', '→')} ${paint('yellow', u.specifier)}`);
    if (graph.unresolved.length > 20) lines.push(paint('gray', `  … ${graph.unresolved.length - 20} more`));
  }
  await output(lines.join('\n'), undefined);
  return 0;
}

async function cmdAnalyze(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      intent: { type: 'string' },
      format: { type: 'string', short: 'f' },
      out: { type: 'string', short: 'o' },
      'fail-on': { type: 'string' },
      depth: { type: 'string' },
    },
  });
  const format = parseFormat(values.format);
  const failOn = values['fail-on'];
  if (failOn !== undefined && !isSeverity(failOn)) throw new UsageError(`Invalid --fail-on severity: ${failOn}`);
  const depth = values.depth !== undefined ? Number(values.depth) : undefined;
  if (depth !== undefined && (!Number.isInteger(depth) || depth < 1)) throw new UsageError('--depth must be a positive integer');

  const intent = intentFrom(values.intent);
  const report = await analyze({
    root: positionals[0] ?? '.',
    ...(values.base ? { base: values.base } : {}),
    ...(intent ? { intent } : {}),
    ...(depth ? { maxDepth: depth } : {}),
  });
  await output(render(report, format), values.out);

  if (failOn && isSeverity(failOn) && report.risks.some((r) => severityRank(r.severity) >= severityRank(failOn))) return 2;
  return 0;
}

async function cmdDeps(args: string[]): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const target = positionals[0];
  if (!target) throw new UsageError('Usage: ratel deps <file> [path]');
  const root = await resolveProjectRoot(positionals[1] ?? '.');
  const file = path.relative(root, path.resolve(target)).split(path.sep).join('/');
  const files = await listProjectFiles(root);
  if (!files.includes(file)) throw new UsageError(`${file} is not a file of the project at ${root}`);
  const graph = await buildDependencyGraph(root, files);
  const impact = await traceImpact(root, graph, [file]);

  const lines = [paint('bold', file), '', paint('bold', 'Imports')];
  const deps = dependenciesOf(graph, file);
  lines.push(...(deps.length ? deps.map((d) => `  → ${d.to} ${paint('gray', `'${d.specifier}'`)}`) : [paint('gray', '  (none)')]));
  const ext = graph.external[file] ?? [];
  if (ext.length) lines.push(`  ${paint('gray', 'packages:')} ${ext.join(', ')}`);
  lines.push('', paint('bold', 'Imported by'));
  const direct = dependentsOf(graph, file);
  lines.push(...(direct.length ? direct.map((d) => `  ← ${d.from}`) : [paint('gray', '  (none)')]));
  if (impact.transitive.length) {
    lines.push('', paint('bold', `Transitive dependents (${impact.transitive.length})`));
    for (const t of impact.transitive) lines.push(`  ${paint('gray', `(${t.distance})`)} ${t.path} ${paint('gray', t.via.join(' → '))}`);
  }
  await output(lines.join('\n'), undefined);
  return 0;
}

async function cmdWatch(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { intent: { type: 'string' }, debounce: { type: 'string' } },
  });
  const intent = intentFrom(values.intent);
  const monitor = await startMonitor({
    root: positionals[0] ?? '.',
    ...(intent ? { intent } : {}),
    ...(values.debounce ? { debounceMs: Number(values.debounce) } : {}),
    onChange: (files) => process.stderr.write(`${paint('gray', `${new Date().toLocaleTimeString()} change:`)} ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` +${files.length - 5}` : ''}\n`),
    onAnalysis: (report) => {
      process.stdout.write(`\n${toText(report, { color: Boolean(color), maxRisks: 10 })}\n`);
    },
    onError: (e) => process.stderr.write(`${paint('red', 'analysis failed:')} ${e instanceof Error ? e.message : String(e)}\n`),
  });

  process.stderr.write(
    `${paint('bold', 'Ratel')} watching ${monitor.store.projectRoot}\n` +
      `${paint('gray', `session ${monitor.session.id} · base ${monitor.session.base?.slice(0, 8) ?? '(no commits)'} · Ctrl+C to stop`)}\n`,
  );
  await monitor.analyzeNow();

  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  const session = await monitor.stop();
  const highest = session.latestReport?.summary.highestSeverity;
  process.stderr.write(
    `\n${paint('gray', 'session saved:')} ${session.id}${highest ? ` · highest risk ${severityBadge(highest, paint).trim()}` : ''}\n` +
      `${paint('gray', 'view it with:')} ratel report ${session.id} --format md\n`,
  );
  return 0;
}

async function cmdSessions(args: string[]): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const root = await resolveProjectRoot(positionals[0] ?? '.');
  const sessions = await new SessionStore(root).list();
  if (!sessions.length) {
    await output(paint('gray', 'No sessions yet. Start one with: ratel watch'), undefined);
    return 0;
  }
  const lines = sessions.map((s) => {
    const r = s.latestReport;
    const status = s.endedAt ? 'ended  ' : paint('green', 'active ');
    const sev = r?.summary.highestSeverity ? severityBadge(r.summary.highestSeverity, paint) : paint('gray', '—'.padEnd(8));
    const files = r ? `${r.summary.filesChanged} files` : 'no analysis';
    return `${s.id}  ${status} ${sev} ${files.padEnd(10)} ${paint('gray', s.intent?.request.slice(0, 60) ?? '')}`;
  });
  await output(lines.join('\n'), undefined);
  return 0;
}

async function cmdReport(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { format: { type: 'string', short: 'f' }, out: { type: 'string', short: 'o' } },
  });
  const id = positionals[0];
  if (!id) throw new UsageError('Usage: ratel report <sessionId> [path]');
  const root = await resolveProjectRoot(positionals[1] ?? '.');
  const session = await new SessionStore(root).get(id);
  if (!session) throw new UsageError(`Session not found: ${id}`);
  if (!session.latestReport) throw new UsageError(`Session ${id} has no analysis yet.`);
  await output(render(session.latestReport, parseFormat(values.format)), values.out);
  return 0;
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
  } catch {
    // no browser available: the URL is printed anyway
  }
}

async function cmdUi(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { port: { type: 'string', short: 'p' }, 'no-open': { type: 'boolean' }, empty: { type: 'boolean' } },
  });
  const port = values.port !== undefined ? Number(values.port) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new UsageError('--port must be 0-65535');
  // No path: reopen the last project (or start empty with --empty, and let the user pick one).
  const root = positionals[0];
  const start = root ? { root } : { restoreLast: !values.empty };
  const inUse = (e: unknown) => (e as { code?: string }).code === 'EADDRINUSE';
  let ui: Awaited<ReturnType<typeof startUiServer>> | undefined;
  if (port !== undefined) {
    // An explicit port is a requirement: never silently pick another one.
    try {
      ui = await startUiServer({ ...start, port });
    } catch (e) {
      if (inUse(e)) throw new UsageError(`Port ${port} is in use. Omit --port to pick a free one automatically.`);
      throw e;
    }
  } else {
    // Default: first free port in 4319-4329, so several projects can be open at once.
    for (let candidate = DEFAULT_UI_PORT; candidate < DEFAULT_UI_PORT + 11 && !ui; candidate++) {
      try {
        ui = await startUiServer({ ...start, port: candidate });
      } catch (e) {
        if (!inUse(e)) throw e;
      }
    }
    ui ??= await startUiServer({ ...start, port: 0 });
    if (ui.port !== DEFAULT_UI_PORT) process.stderr.write(paint('gray', `port ${DEFAULT_UI_PORT} is busy (another Ratel UI?), using ${ui.port}\n`));
  }
  process.stderr.write(
    `${paint('bold', 'Ratel')} ${ui.root ? `UI for ${ui.root}` : 'UI · nenhum projeto aberto (escolha um na interface)'}
  ${paint('cyan', ui.url)}
${paint('gray', '  local only (127.0.0.1) · Ctrl+C to stop')}
`,
  );
  if (!values['no-open']) openBrowser(ui.url);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await ui.close();
  return 0;
}

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  scan: cmdScan,
  analyze: cmdAnalyze,
  deps: cmdDeps,
  watch: cmdWatch,
  sessions: cmdSessions,
  report: cmdReport,
  ui: cmdUi,
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === '-v' || command === '--version') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
    return 1;
  }
  if (rest.includes('-h') || rest.includes('--help')) {
    process.stdout.write(HELP);
    return 0;
  }
  return handler(rest);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof UsageError || error instanceof AnalysisError || (error as { code?: string })?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      process.stderr.write(`${paint('red', 'error:')} ${(error as Error).message}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`${paint('red', 'unexpected error:')} ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exitCode = 1;
    }
  },
);
