# Ratel MCP Server

[Leia em português](MCP.pt-BR.md)

The MCP server lets coding agents (Claude Code, Cursor, Claude Desktop or any MCP client) tell Ratel **what the task is** and check the impact of their own changes before they finish.

It runs locally over stdio. No code leaves the machine.

## Tools

| Tool | When the agent uses it | Effect |
|---|---|---|
| `ratel_start_session` | At the start of a task | Opens a change session with the intent (the original request), starts monitoring and warns about changes that already existed |
| `ratel_check_impact` | Before editing shared modules | Direct/transitive dependents and the exported API of the files |
| `ratel_analyze` | Before declaring the task done | Changed files, impact, contracts, scope vs. intent, risks with evidence |
| `ratel_record_event` | On relevant decisions | Records the event in the session history |
| `ratel_end_session` | At the end | Final analysis, ends and saves the session in `.ratel/` |

The server also sends **instructions** to the MCP client describing this flow, so the agent knows when to call each tool.

`ratel_analyze` accepts `format`: `summary` (default, compact for agents), `markdown` (full report) or `json`.

## Installation

The server is published as `@ratel-dev/mcp` (binary `ratel-mcp`). It uses the current directory as the project, or the path given with `--root` (the `RATEL_ROOT` environment variable also works).

### Claude Code

Inside the project you want to monitor:

```bash
claude mcp add ratel -- npx -y @ratel-dev/mcp
```

Claude Code starts the server with the project directory as `cwd`, so `--root` is not needed. To share it with your team through `.mcp.json`, add `--scope project`.

### Claude Desktop / Cursor / others

Add to the client's MCP configuration (`claude_desktop_config.json`, `.cursor/mcp.json`, etc.):

```json
{
  "mcpServers": {
    "ratel": {
      "command": "npx",
      "args": ["-y", "@ratel-dev/mcp", "--root", "/path/to/your/project"]
    }
  }
}
```

Here `--root` is required, because these clients do not start the server inside the project.

### From a clone

```bash
npm install && npm run build
claude mcp add ratel -- node /path/to/ratel/packages/mcp/dist/index.js
```

### Making it consistent

Agents follow the server's instructions, but one line in the project's instruction file (`CLAUDE.md`, `.cursorrules`, `AGENTS.md`) makes it more reliable:

```markdown
For every coding task: call `ratel_start_session` with my literal request at the start,
and `ratel_analyze` before saying you are done. Fix or justify high/critical risks.
```

## Reviewing later

Sessions are saved in the project:

```bash
ratel sessions
ratel report <sessionId> --format md
```

## Design notes

- **stdout is the protocol**: logs go to stderr.
- **Pre-existing changes**: when a session starts, files that were already modified are listed and recorded in the `preexisting-changes` event, so they are not silently attributed to the agent.
- **One active session per server**: starting another one ends the previous one.
- Errors come back as `isError` tool results and never bring the server down.
