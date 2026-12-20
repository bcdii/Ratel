#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createRatelServer, SERVER_VERSION } from './server.js';

// stdout carries the MCP protocol: everything human-readable goes to stderr.
const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

if (values.help) {
  process.stderr.write('Usage: ratel-mcp [--root <project path>]\nRuns the Ratel MCP server over stdio. Default root: current directory.\n');
  process.exit(0);
}
if (values.version) {
  process.stderr.write(`${SERVER_VERSION}\n`);
  process.exit(0);
}

const root = values.root ?? process.env.RATEL_ROOT ?? process.cwd();
const { server, close } = createRatelServer({ root });

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await close();
    await server.close();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
process.stderr.write(`[ratel] MCP server ${SERVER_VERSION} ready (root: ${root})\n`);
