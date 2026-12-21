<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/ratel-logo-dark.svg">
    <img src="docs/brand/ratel-logo-light.svg" alt="Ratel" width="240">
  </picture>
</p>

<p align="center">
  <strong>See what a change really touches before you accept it.</strong><br>
  Local-first change impact analysis for TypeScript and JavaScript, built for the age of AI coding agents.
</p>

<p align="center">
  <a href="https://github.com/bcdii/Ratel/actions/workflows/ci.yml"><img src="https://github.com/bcdii/Ratel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@ratel-dev/cli"><img src="https://img.shields.io/npm/v/@ratel-dev/cli?label=%40ratel%2Fcli" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <img src="https://img.shields.io/badge/runs-100%25%20local-2ea44f" alt="100% local">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#a-tour">Tour</a> ·
  <a href="#use-it-with-ai-agents-mcp">AI agents (MCP)</a> ·
  <a href="#what-ratel-detects">What it detects</a> ·
  <a href="README.pt-BR.md">Português</a>
</p>

<p align="center">
  <img src="docs/media/monitor.png" alt="Ratel monitoring a change made by an AI agent: dependency map, analysis summary and risks" width="960">
</p>

## Why Ratel

AI agents can change ten files in a minute. A diff shows you **what** changed, but not **what else it breaks**: the file that imports a function whose signature just changed, the `.env` with a live key that slipped in, the auth setting that had nothing to do with the task.

Ratel watches your working tree and, on every save, answers three questions with evidence:

1. **What changed?** Files, lines and public contracts (exports and their signatures).
2. **What does it affect?** Every file that imports a changed file, directly or through a chain of imports.
3. **What deserves attention?** Broken contracts, secrets, sensitive files, risky config and changes outside the scope of the request.

Every finding points at its evidence: the diff line, the import edge, or the signature before and after. Ratel does not use AI to judge your code. It is deterministic static analysis on top of git, so the same change always gives the same answer.

## Quick start

Inside any git repository, with Node.js 20.11+ and git installed:

```bash
npx @ratel-dev/cli ui .        # live interface in your browser (http://localhost:4319)
npx @ratel-dev/cli analyze .   # the same analysis in the terminal
```

Change a few files, or let your AI agent do it, and watch the analysis update as you save.

The interface speaks **English, Portuguese and Spanish**: it follows your browser language, and **Settings › Language** switches it. The CLI and the MCP server stay in English.

## Install

Ratel runs on **macOS, Windows and Linux**. Pick whichever fits how you work:

| | macOS | Windows | Linux |
|---|---|---|---|
| **CLI + web interface** (npm) | `npm i -g @ratel-dev/cli` | `npm i -g @ratel-dev/cli` | `npm i -g @ratel-dev/cli` |
| **Desktop app** ([releases](https://github.com/bcdii/Ratel/releases/latest)) | `.dmg` for Apple Silicon or Intel | `setup.exe` installer or portable `.exe` | `.AppImage` or `.deb` |
| **From source** | `git clone` + `npm install` + `npm start` | same | same |

With the npm package installed, run `ratel ui` inside a project, or `ratel --help` for every command. Without installing anything, `npx @ratel-dev/cli <command>` works the same way.

**Requirements:** [Node.js](https://nodejs.org) 20.11 or newer (not needed for the desktop app) and [git](https://git-scm.com/downloads) on the `PATH`. On Windows that means [Git for Windows](https://git-scm.com/download/win).

<details>
<summary>Platform notes</summary>

- **macOS:** the desktop app is not notarized yet, so the first time macOS says it cannot verify Ratel. Click **Done**, open **System Settings › Privacy & Security**, scroll down and click **Open Anyway** next to the message about Ratel.
- **Windows:** the installer is not signed yet. If SmartScreen appears, choose **More info › Run anyway**. Files open in VS Code when the `code` command is available, otherwise in the default app (set `RATEL_EDITOR`, e.g. `cursor -g`, to choose another editor).
- **Linux:** make the AppImage executable (`chmod +x Ratel-*.AppImage`) or install the `.deb` with `sudo apt install ./Ratel-*.deb`. The **Choose folder…** button uses `zenity` or `kdialog` when installed; otherwise use the folder browser or paste the path. Only source folders are watched, so `node_modules` never counts against the inotify limit.

</details>

### From source

```bash
git clone https://github.com/bcdii/Ratel.git
cd Ratel
npm install
npm start                       # build and open the interface (pick a project in it)
npm start -- /path/to/project   # ... or open a project straight away
npm run desktop                 # the desktop app
npm run desktop:dist            # build the installer for your OS into packages/desktop/release
```

## How it works

```
 your request ──► agent / you edit files ──► Ratel re-analyses on every save ──► you review the evidence and approve
                                               │
                                               ├─ git diff against the session base
                                               ├─ import graph of the whole project
                                               ├─ exported contracts before vs. after
                                               └─ protection rules (secrets, config, scope…)
```

1. **Start a session** with what was asked: "Add discount codes to checkout". An agent can do this for you through [MCP](#use-it-with-ai-agents-mcp).
2. **Ratel follows every save**, re-running the analysis in about 100 ms on a typical project.
3. **You review and decide.** Approving records your decision for that exact set of changes. Nothing is committed, and any new edit asks for a fresh review.

## A tour

### Monitor: one screen for the whole change

What was requested next to what was implemented, the dependency map of the change, the risks and the diff. Files changed outside the scope of the request are called out ([screenshot above](#why-ratel)).

### Impact map: why each file is affected

<img src="docs/media/impact-map.png" alt="Impact map with the detail panel explaining why cart.ts may break" width="960">

Changed files sit in the middle, what they use on the left and everything that depends on them on the right. Click any file to see **why** it is connected, which functions are involved, what can happen and where in the code it is used.

### Changes: contracts, not just lines

<img src="docs/media/diff.png" alt="Diff of price.ts with the formatPrice signature before and after" width="960">

Above the diff, Ratel shows when an exported function changed its signature and whether the change is backward compatible (only optional parameters added) or not.

### Risks: ranked, with evidence

<img src="docs/media/risks.png" alt="List of risks ranked by severity" width="960">

From critical to info, each with the rule that raised it and the exact evidence. Secrets are always redacted in the evidence.

### Architecture: where the change lands

<img src="docs/media/architecture.png" alt="Architecture view showing which layers the change reaches" width="960">

Ratel infers the layers of the project (interface, services, data, config, tests…) from file paths and lights up the ones the current change reaches.

## The CLI

```bash
ratel ui [path]                    # web interface (port 4319, or the next free one)
ratel analyze [path]               # analyse current changes against HEAD
ratel analyze . --intent "Add discount codes to checkout"
ratel analyze . --format md --out impact.md --fail-on high   # exit code 2 on risk >= high
ratel watch . --intent "Refactor the cart"                   # re-analyse on every change until Ctrl+C
ratel deps src/billing/price.ts    # who depends on a file
ratel scan [path]                  # project structure and dependency graph
ratel sessions / ratel report <id> # past sessions and their reports
```

Example output:

```text
Ratel acme-shop · main · base ecba0d97
intent: Add discount codes to checkout

  5 files changed +18 −6   1 contract changes   4 direct / 1 transitive impacted
  risks: 1 critical, 2 high, 2 low, 2 info

Risks
  CRITICAL Sensitive file added: .env.local
           › .env.local  status: added (untracked)

  HIGH     Possible secret added in .env.local
           › .env.local:1  Stripe key: STRIPE_SECRET_KEY=sk_t…Wq

  HIGH     Signature changed: formatPrice
           › src/billing/price.ts  before: (cents: number, currency: string): string
           › src/billing/price.ts  after:  (cents: number, currency: string, discountCents: number): string
           › src/cart/cart.ts  src/cart/cart.ts imports src/billing/price.ts

  LOW      Possibly out of scope: src/auth/session.ts
           › src/auth/session.ts  no intent term matched; no dependency link to in-scope files
```

`--fail-on` makes it a quality gate in CI: `npx @ratel-dev/cli analyze . --base origin/main --fail-on high`.

## Use it with AI agents (MCP)

Ratel ships an MCP server, so coding agents can declare what they were asked to do and check the impact of their own changes before they say they are done.

```bash
claude mcp add ratel -- npx -y @ratel-dev/mcp
```

The agent opens a session with your request, checks dependents before editing shared code, and runs `ratel_analyze` before finishing, fixing or justifying high and critical risks. You follow the same session live in the interface. Setup for Cursor, Claude Desktop and other clients is in [docs/MCP.md](docs/MCP.md).

## What Ratel detects

| Area | What it finds |
|---|---|
| **Contracts** | Removed exports; changed signatures of functions, classes and constants, telling backward-compatible changes (new optional parameters) apart from breaking ones; severity raised when other files import the module |
| **Impact** | Files affected directly and transitively, with the import chain that leads to each one; files left importing a deleted or renamed file; new imports that do not resolve |
| **Secrets** | AWS, GitHub, Slack, Stripe, Google and npm tokens, private keys, `sk-` API keys, hard-coded credentials in code and `KEY=value` credentials in `.env`, YAML and other config files |
| **Sensitive files** | `.env*`, keys and certificates, `.npmrc`, credential and secret files |
| **Supply chain & config** | New or changed dependencies, install scripts (`postinstall`…), build, lint, CI and Docker configuration |
| **Scope** | Changes with no link to the request, by its terms and by the import graph (a heuristic, and labelled as such) |
| **Hygiene** | Source changed without test changes, `eval`, `@ts-ignore`, disabled lint rules, `.only`/`.skip` tests, child processes |

Dependency resolution understands relative imports, `tsconfig` `paths`, workspace packages, `.js → .ts` (NodeNext), CommonJS `require` and dynamic `import()`.

**Language support:** dependency and contract analysis covers **TypeScript and JavaScript**. Changes to any other file are still listed and checked for secrets, sensitive files and scope.

## Privacy

- Everything runs on your machine. No code, metadata or telemetry is sent anywhere.
- The interface listens on `127.0.0.1` only, rejects requests with a foreign `Host` header (DNS rebinding protection) and only accepts writes as `application/json`.
- Sessions and decisions are stored in `<project>/.ratel/`, which gets its own `.gitignore`. Your repository's `.gitignore` is never touched.

## Desktop app (beta)

The same interface in a native window, with the server running inside the app. Download it for your system from the [latest release](https://github.com/bcdii/Ratel/releases/latest), or build it from source with `npm run desktop:dist`. **File › Open Project…** opens another repository, and **File › Open in Browser** shows the same session in your browser.

## Packages

| Package | What it is |
|---|---|
| [`@ratel-dev/cli`](packages/cli) | The `ratel` command |
| [`@ratel-dev/mcp`](packages/mcp) | MCP server for coding agents (`ratel-mcp`) |
| [`@ratel-dev/core`](packages/core) | The analysis engine, usable as a library |
| [`@ratel-dev/server`](packages/server) / [`@ratel-dev/ui`](packages/ui) | Local HTTP API with live events, and the React interface |
| [`@ratel-dev/desktop`](packages/desktop) | Electron shell (beta) |

## Development

```bash
npm install
npm run dev                          # watch mode: tsc + API + Vite with hot reload
npm run dev -- /path/to/project      # ... analysing another project
npm run build                        # tsc -b + vite build
npm test                             # vitest, against real temporary git repositories
```

To get a global `ratel` command from your clone: `npm link -w @ratel-dev/cli`. Design notes (in Portuguese) are in [docs/SPEC.md](docs/SPEC.md).

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). For security problems, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
