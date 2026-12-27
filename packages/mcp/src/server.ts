import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  analyze,
  buildDependencyGraph,
  extractExports,
  isSourceFile,
  listProjectFiles,
  resolveProjectRoot,
  startMonitor,
  toJSON,
  toMarkdown,
  traceImpact,
  type AnalysisReport,
  type ChangeIntent,
  type Monitor,
} from '@ratel-dev/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { toAgentSummary } from './format.js';

export const SERVER_VERSION = '0.1.4';

export const INSTRUCTIONS = `Ratel analyses the changes you make to this project: what changed, which other files are affected, broken contracts, risky edits and changes outside the task scope.

Recommended workflow for every coding task:
1. At the start, call ratel_start_session with the user's original request copied verbatim as "intent".
2. Before changing a shared module, call ratel_check_impact to see who depends on it and its exported API.
3. Before telling the user the task is done, call ratel_analyze and address high/critical risks (or explain why they are intended).
4. When finished, call ratel_end_session.
Use ratel_record_event for notable decisions (e.g. "renamed X because Y").`;

export interface RatelServerOptions {
  /** Project directory. Defaults to process.cwd(). */
  root?: string;
  /** Debounce for the file watcher, ms. */
  debounceMs?: number;
}

export interface RatelServer {
  server: McpServer;
  /** Stops the active session (if any). Call on shutdown. */
  close(): Promise<void>;
}

function text(t: string): CallToolResult {
  return { content: [{ type: 'text', text: t }] };
}

function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function render(report: AnalysisReport, format: 'summary' | 'markdown' | 'json'): string {
  if (format === 'json') return toJSON(report);
  if (format === 'markdown') return toMarkdown(report);
  return toAgentSummary(report);
}

export function createRatelServer(options: RatelServerOptions = {}): RatelServer {
  const server = new McpServer({ name: 'ratel', version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  let monitor: Monitor | undefined;
  let rootPromise: Promise<string> | undefined;
  const projectRoot = () => (rootPromise ??= resolveProjectRoot(options.root ?? process.cwd()));

  const formatSchema = z
    .enum(['summary', 'markdown', 'json'])
    .optional()
    .describe('summary (default): compact text for agents; markdown: full human report; json: raw data');

  server.registerTool(
    'ratel_start_session',
    {
      title: 'Start change session',
      description:
        'Start monitoring a coding task. Call this at the beginning of a task, passing the user request verbatim as intent. Later analyses compare changes against the repository state at this moment and against the intent. Starting a new session ends the previous one.',
      inputSchema: {
        intent: z.string().min(1).describe("The user's original request, verbatim."),
        goals: z.array(z.string()).optional().describe('Optional list of concrete goals/acceptance criteria.'),
        agent: z.string().optional().describe('Name of the calling agent, e.g. "claude-code".'),
      },
    },
    async ({ intent, goals, agent }) => {
      try {
        const root = await projectRoot();
        const previous = monitor?.active ? await monitor.stop() : undefined;

        const changeIntent: ChangeIntent = {
          request: intent,
          ...(goals?.length ? { goals } : {}),
          source: agent ? `mcp:${agent}` : 'mcp',
        };
        monitor = await startMonitor({
          root,
          intent: changeIntent,
          ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
          onError: (e) => process.stderr.write(`[ratel] analysis failed: ${errorMessage(e)}\n`),
        });
        const base = monitor.session.base;
        const preexisting = monitor.preexisting;

        const lines = [
          `Session ${monitor.session.id} started for ${root}.`,
          `Base revision: ${base ? base.slice(0, 10) : '(repository has no commits)'}.`,
        ];
        if (previous) lines.push(`Previous session ${previous.id} was ended.`);
        if (preexisting.length) {
          lines.push(
            '',
            `Note: ${preexisting.length} file(s) already had uncommitted changes before this session and will appear in analyses:`,
            ...preexisting.slice(0, 20).map((f) => `- ${f}`),
          );
        }
        return text(lines.join('\n'));
      } catch (e) {
        return fail(`Could not start session: ${errorMessage(e)}`);
      }
    },
  );

  server.registerTool(
    'ratel_analyze',
    {
      title: 'Analyse current changes',
      description:
        'Analyse the current changes: changed files, files impacted through imports, contract (export) changes, scope vs. intent, and risks with evidence. Call before reporting a task as done. Without an active session, compares the working tree against HEAD (or "base").',
      inputSchema: {
        format: formatSchema,
        base: z.string().optional().describe('Git revision to compare against when no session is active. Default HEAD.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ format, base }) => {
      try {
        let report: AnalysisReport | undefined;
        if (monitor?.active && !base) {
          report = await monitor.analyzeNow();
          if (!report) return fail('Analysis failed. See the server log for details.');
        } else {
          report = await analyze({ root: await projectRoot(), ...(base ? { base } : {}) });
        }
        return text(render(report, format ?? 'summary'));
      } catch (e) {
        return fail(`Analysis failed: ${errorMessage(e)}`);
      }
    },
  );

  server.registerTool(
    'ratel_check_impact',
    {
      title: 'Check impact before editing',
      description:
        'Before modifying files, see who depends on them (direct and transitive importers) and their exported API. Changing an export listed here affects every dependent shown.',
      inputSchema: {
        files: z.array(z.string()).min(1).max(20).describe('Paths relative to the project root (or absolute).'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ files }) => {
      try {
        const root = await projectRoot();
        const all = await listProjectFiles(root);
        const graph = await buildDependencyGraph(root, all);
        const sections: string[] = [];
        for (const input of files) {
          const rel = path.relative(root, path.resolve(root, input)).split(path.sep).join('/');
          if (!all.includes(rel)) {
            sections.push(`${rel}: not found in the project.`);
            continue;
          }
          const impact = await traceImpact(root, graph, [rel]);
          const lines = [`${rel}`];
          lines.push(
            `  direct dependents (${impact.direct.length}): ${impact.direct.map((d) => d.path).join(', ') || 'none'}`,
            `  transitive dependents: ${impact.transitive.length}${impact.transitive.length ? ` (e.g. ${impact.transitive.slice(0, 8).map((t) => t.path).join(', ')})` : ''}`,
          );
          if (isSourceFile(rel)) {
            const exports = [...extractExports(await fs.readFile(path.join(root, rel), 'utf8'), rel).values()];
            lines.push(`  exports (${exports.length}):`);
            for (const e of exports.slice(0, 30)) lines.push(`    ${e.kind} ${e.name} ${e.signature}`);
          }
          const imports = graph.edges.filter((e) => e.from === rel).map((e) => e.to);
          if (imports.length) lines.push(`  imports: ${imports.join(', ')}`);
          sections.push(lines.join('\n'));
        }
        return text(sections.join('\n\n'));
      } catch (e) {
        return fail(`Could not check impact: ${errorMessage(e)}`);
      }
    },
  );

  server.registerTool(
    'ratel_record_event',
    {
      title: 'Record session event',
      description:
        'Record a notable step of the task in the session history (a decision, a command run, a deliberate out-of-scope change and why). Requires an active session.',
      inputSchema: {
        kind: z.string().min(1).describe('Short category, e.g. "decision", "command", "test-run", "note".'),
        message: z.string().min(1),
        files: z.array(z.string()).optional(),
      },
    },
    async ({ kind, message, files }) => {
      if (!monitor?.active) return fail('No active session. Call ratel_start_session first.');
      await monitor.recordEvent({ kind, message, ...(files?.length ? { files } : {}) });
      return text(`Recorded ${kind} event in session ${monitor.session.id}.`);
    },
  );

  server.registerTool(
    'ratel_end_session',
    {
      title: 'End change session',
      description: 'Run a final analysis, end the active session and return its report. The session stays saved in .ratel/ for the user to review.',
      inputSchema: { format: formatSchema },
    },
    async ({ format }) => {
      if (!monitor?.active) return fail('No active session.');
      try {
        await monitor.analyzeNow();
        const session = await monitor.stop();
        const body = session.latestReport ? render(session.latestReport, format ?? 'summary') : 'No analysis was produced.';
        const agentEvents = session.events.filter((e) => e.type === 'agent.event').length;
        return text(
          `Session ${session.id} ended (${session.events.length} events, ${agentEvents} from the agent).\n` +
            `The user can review it with: ratel report ${session.id} --format md\n\n${body}`,
        );
      } catch (e) {
        return fail(`Could not end session: ${errorMessage(e)}`);
      }
    },
  );

  return {
    server,
    async close() {
      if (monitor?.active) await monitor.stop();
    },
  };
}
