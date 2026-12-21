# Contributing to Ratel

Thanks for taking the time to help. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with the **Bug report** template. The most useful reports include:

- the Ratel version (`npx @ratel-dev/cli --version`, or the footer of the app);
- your operating system and Node.js version;
- what you changed in the project, what Ratel reported, and what you expected instead.

A missed dependency or a wrong alert is a bug worth reporting, even when you cannot share the project. A small repository that reproduces it is the fastest way to a fix.

Security issues should not go in a public issue: see [SECURITY.md](SECURITY.md).

## Setting up the project

You need [Node.js](https://nodejs.org) 20.11 or newer and [git](https://git-scm.com).

```bash
git clone https://github.com/bcdii/Ratel.git
cd Ratel
npm install
npm run dev                          # watch mode: tsc + API + Vite with hot reload
npm run dev -- /path/to/project      # ... analysing another project
```

Other useful commands:

```bash
npm run build                        # tsc -b + vite build
npm test                             # vitest, against real temporary git repositories
npm run desktop                      # build and open the desktop app
npm link -w @ratel-dev/cli           # a global `ratel` command from your clone
```

## Where things live

| Package | What it does |
| --- | --- |
| `packages/core` | The analysis: git, diff, dependency graph, contracts, risks and scope |
| `packages/server` | Local HTTP API used by the interface |
| `packages/ui` | React interface |
| `packages/cli` | `ratel` command: `ui`, `analyze`, `scan`, `deps`, `watch` and the CI gate |
| `packages/mcp` | MCP server for AI coding agents |
| `packages/desktop` | Electron app |

Design notes (in Portuguese) are in [docs/SPEC.md](docs/SPEC.md).

## Pull requests

1. For anything larger than a small fix, open an issue first so we can agree on the approach.
2. Keep the change focused on one thing.
3. Add or update tests. Tests run against real temporary git repositories, so a new rule or resolver case usually gets a small fixture project.
4. Run `npm test` and `npm run build` before opening the PR.
5. Update the README (both languages) when the change affects how people use Ratel.

A few principles the project tries to keep:

- **Deterministic:** the same change always gives the same result. No AI model judges the code.
- **Evidence first:** every alert points to the line, import or signature that caused it.
- **Local only:** no code, metadata or telemetry leaves the machine.
- **Few false alarms:** an alert that is often wrong teaches people to ignore all alerts.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
