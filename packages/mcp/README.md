# @ratel-dev/mcp

MCP server for Ratel: lets coding agents declare the task intent and check the impact of their own changes (dependents, broken contracts, secrets, out-of-scope edits) before they report the task as done.

```bash
claude mcp add ratel -- npx -y @ratel-dev/mcp
```

For other clients pass the project with `--root /path/to/project`. Tools: `ratel_start_session`, `ratel_check_impact`, `ratel_analyze`, `ratel_record_event`, `ratel_end_session`. Runs locally over stdio. MIT licensed.
