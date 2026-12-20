<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/ratel-logo-dark.svg">
    <img src="docs/brand/ratel-logo-light.svg" alt="Ratel" width="240">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/bcdii/Ratel/actions/workflows/ci.yml"><img src="https://github.com/bcdii/Ratel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@ratel/cli"><img src="https://img.shields.io/npm/v/@ratel/cli?label=%40ratel%2Fcli" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
</p>

# Ratel

**Fearless about what AI changes.** An open source, local-first tool that shows what changed in a project, what it affects and what deserves your attention.

> AI can write the code. Ratel helps you understand what changed, what was affected and what needs a closer look.

<!-- TODO: record a 15 s demo and save it as docs/media/demo.gif, then uncomment:
<p align="center"><img src="docs/media/demo.gif" alt="Ratel flagging a breaking change live" width="900"></p>
-->

> [!NOTE]
> **Supports TypeScript and JavaScript projects** (ESM, CommonJS, `tsconfig` paths, workspaces). Changes to any file are listed and checked for secrets, sensitive files and scope, but dependency and contract analysis only covers TS/JS for now.

[Leia em português](README.pt-BR.md)

## Quick start

Inside any git repository:

```bash
npx @ratel/cli analyze .   # what changed, what it affects, the risks
npx @ratel/cli ui .        # the same, live, in your browser
```

Every finding comes with **evidence**: the diff line, the import edge or the signature before and after.

```text
Risks
  CRITICAL Sensitive file added: .env
           › .env  status: added (untracked)

  HIGH     Possible secret added in .env
           › .env:1  API key: API_KEY=sk-live-…

  HIGH     Signature changed: price
           › src/price.ts  before: (a: number)
           › src/price.ts  after:  (a: number, b: number)
           › src/cart.ts  src/cart.ts imports src/price.ts
```

### With AI agents (MCP)

Let your coding agent report what it was asked to do and check the impact of its own changes before it says it is done:

```bash
claude mcp add ratel -- npx -y @ratel/mcp
```

Other clients and details in [docs/MCP.md](docs/MCP.md).

## What's included

- **Core engine** (`@ratel/core`): scanner, git integration, TS/JS dependency graph, impact analysis, contracts (exports), protection rules, intent vs. changes, sessions, monitoring and reports.
- **CLI** (`@ratel/cli`).
- **MCP server** (`@ratel/mcp`): agents declare the task intent and query the impact of their own changes.
- **Local web interface** (`@ratel/ui` + `@ratel/server`): `ratel ui` opens sessions, summary, annotated diff, dependencies, risks and history in the browser, updating live.
- **Desktop app** (`@ratel/desktop`, Electron, **beta**): the same interface in a native window, with the server running inside the app.

## What is detected

| Pillar | Examples |
|---|---|
| Dependency intelligence | relative imports, `tsconfig` `paths`, workspace packages, `.js → .ts` (NodeNext), CommonJS and `import()` |
| Change impact analysis | files affected directly and transitively, with the import chain that leads to each one |
| Change protection | removed export or changed signature (telling compatible changes apart), imports pointing at deleted or renamed files, new imports that do not resolve, `.env`/keys, secrets in the diff, install scripts, dependencies, build/CI configs, files with many dependents, changes outside the scope of the intent |

## CLI

```bash
ratel ui [path]                  # web interface (http://localhost:4319, or the next free port)
ratel scan [path]                # project structure and dependency graph
ratel analyze [path] --intent "Require a strong password on sign-up"
ratel analyze . --format md --out impact.md --fail-on high   # exit 2 on risk >= high (CI-friendly)
ratel watch . --intent "Refactor the cart"                   # re-analyse on every change until Ctrl+C
ratel deps src/billing/price.ts  # who depends on a file
```

Without a path, `ratel ui` reopens the last project (if it still exists); `--empty` starts with none. Switch projects by clicking the project name at the top of the sidebar. The **Open project** window offers the macOS folder picker, a folder browser that lists git repositories first, a field to paste a path, and recent projects (stored in `~/.ratel/recent.json`, or `$RATEL_CONFIG_DIR`).

The folder must be a git repository. A subfolder works too: Ratel walks up to the repository root.

### Privacy and security

- Everything runs on your machine. No code or telemetry leaves it.
- The interface listens on `127.0.0.1` only, rejects requests with another `Host` (DNS rebinding protection) and only accepts writes with `application/json`.
- Session data lives in `<project>/.ratel/`, which gets its own `.gitignore`. Your repository's `.gitignore` is never touched.

## Desktop app (beta)

```bash
npm run desktop                         # native window (Electron)
npm run desktop -- /path/to/project     # ... opening a project
npm run desktop:dist                    # build the installer into packages/desktop/release
```

- The server starts inside the app on `127.0.0.1` at a random port; external links open in the system browser.
- **File › Open Project…** (`⌘O`) uses the native folder picker; **File › Open in Browser** (`⇧⌘B`) opens the same session in the browser.
- Window size and position are kept in `~/.ratel/desktop-window.json`; recent projects are shared with the browser mode.

The installer is **not signed** yet: on another Mac, open it the first time with right-click › **Open**. To build for Windows or Linux, run `npm run desktop:dist` on that system. Packaging happens in a system temp folder (exFAT external drives cannot hold the symlinks of a `.app`), and only the installers are copied back.

## Development

Requires Node.js ≥ 20.11 and git.

```bash
npm install
npm start                            # build and open the interface (pick a project in it)
npm start -- /path/to/project        # ... or open a project straight away
npm run dev                          # development mode (opens the browser)
npm run build                        # tsc -b + vite build of the interface
npm test                             # vitest (uses real temporary git repositories)
```

`npm run dev` runs three processes with labelled output:

- `[tsc]` recompiles core/server/cli/mcp on every change (errors only);
- `[api]` the Ratel API, restarted when the compiled code changes;
- `[ui]` Vite, with hot reload and `/api` proxied to the API.

`tsc` watches folders instead of individual files (`--watchFile useFsEventsOnParentDirectory`): on exFAT volumes, such as external SSDs, per-file watching misses edits.

To get a global `ratel` command while developing: `npm link -w @ratel/cli`.

The design notes (in Portuguese) are in [docs/SPEC.md](docs/SPEC.md).

## License

[MIT](LICENSE)
