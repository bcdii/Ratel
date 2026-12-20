# @ratel-dev/cli

Command line interface for [Ratel](https://github.com/bcdii/Ratel): local-first change impact analysis for TypeScript and JavaScript projects. It shows what changed, what it affects and what deserves attention, with evidence for every finding.

```bash
npx @ratel-dev/cli analyze .                    # changes, impact and risks against HEAD
npx @ratel-dev/cli ui .                         # live web interface on 127.0.0.1
npx @ratel-dev/cli analyze . --fail-on high     # exit code 2 on risk >= high (for CI)
```

Run `ratel --help` for every command. Everything runs on your machine. MIT licensed.
