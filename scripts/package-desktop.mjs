#!/usr/bin/env node
// Packages the desktop app: `npm run desktop:dist [-- --dir]`
//
// Builds in a staging folder on the system temp disk, not in the repo: external drives (exFAT) cannot hold
// the symlinks a macOS .app needs and fill node_modules with "._*" metadata files that break the packager.
// Only what the app runs is copied: the compiled packages, the built UI and the TypeScript parser.
// Installers (.dmg/.zip/.exe/.AppImage…) are copied back to packages/desktop/release.
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(repo, 'packages/desktop');
const stage = path.join(os.tmpdir(), 'ratel-desktop-build');
const dirOnly = process.argv.includes('--dir');

const skip = (src) => {
  const name = path.basename(src);
  return name.startsWith('._') || name === '.DS_Store' || name.endsWith('.map') || name.endsWith('.tsbuildinfo');
};
const copy = (from, to) => fs.cp(from, to, { recursive: true, dereference: true, filter: (src) => !skip(src) });
const readJson = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));

async function main() {
  const pkg = await readJson(path.join(desktop, 'package.json'));
  const electronVersion = (await readJson(path.join(repo, 'node_modules/electron/package.json'))).version;

  await fs.rm(stage, { recursive: true, force: true });
  await fs.mkdir(stage, { recursive: true });

  // The app itself.
  await copy(path.join(desktop, 'dist'), path.join(stage, 'dist'));
  await copy(path.join(desktop, 'build'), path.join(stage, 'build'));
  await fs.writeFile(
    path.join(stage, 'package.json'),
    JSON.stringify(
      {
        name: 'ratel-desktop',
        productName: 'Ratel',
        version: pkg.version,
        description: pkg.description,
        author: pkg.author,
        homepage: pkg.homepage,
        license: pkg.license,
        type: 'module',
        main: 'dist/main.js',
        // Declared so the packager collects them from node_modules below.
        dependencies: {
          '@ratel-dev/core': pkg.version,
          '@ratel-dev/server': pkg.version,
          '@ratel-dev/ui': pkg.version,
          typescript: (await readJson(path.join(repo, 'node_modules/typescript/package.json'))).version,
        },
      },
      null,
      2,
    ),
  );

  // Runtime packages, as plain folders (no workspace symlinks).
  const nm = path.join(stage, 'node_modules');
  for (const name of ['core', 'server']) {
    const src = path.join(repo, 'packages', name);
    await copy(path.join(src, 'dist'), path.join(nm, '@ratel-dev', name, 'dist'));
    await fs.copyFile(path.join(src, 'package.json'), path.join(nm, '@ratel-dev', name, 'package.json'));
  }
  await copy(path.join(repo, 'packages/ui/dist'), path.join(nm, '@ratel-dev/ui/dist'));
  await fs.copyFile(path.join(repo, 'packages/ui/package.json'), path.join(nm, '@ratel-dev/ui/package.json'));
  // @ratel-dev/core only parses source files: the compiler's single runtime file is enough.
  const ts = path.join(repo, 'node_modules/typescript');
  await copy(path.join(ts, 'lib/typescript.js'), path.join(nm, 'typescript/lib/typescript.js'));
  await fs.copyFile(path.join(ts, 'package.json'), path.join(nm, 'typescript/package.json'));
  await fs.copyFile(path.join(ts, 'LICENSE.txt'), path.join(nm, 'typescript/LICENSE.txt')).catch(() => undefined);

  // The packaged app must not reach for dev-only dependencies of the workspace packages.
  for (const name of ['core', 'server', 'ui']) {
    const file = path.join(nm, '@ratel-dev', name, 'package.json');
    const p = await readJson(file);
    delete p.devDependencies;
    if (name === 'ui') delete p.dependencies; // the UI ships pre-built in dist/
    if (name === 'server') p.dependencies = { '@ratel-dev/core': p.version, '@ratel-dev/ui': p.version };
    if (name === 'core') p.dependencies = { typescript: (await readJson(path.join(ts, 'package.json'))).version };
    await fs.writeFile(file, JSON.stringify(p, null, 2));
  }

  const config = await readJson(path.join(desktop, 'electron-builder.json'));
  Object.assign(config, {
    electronVersion,
    npmRebuild: false,
    directories: { ...config.directories, output: path.join(stage, 'release') },
    files: ['dist/**/*', 'build/icon.png', 'package.json', 'node_modules/**/*'],
  });
  await fs.writeFile(path.join(stage, 'electron-builder.json'), JSON.stringify(config, null, 2));

  const builder = path.join(repo, 'node_modules/electron-builder/cli.js');
  const args = [builder, '--projectDir', stage, '--config', path.join(stage, 'electron-builder.json'), '--publish', 'never', ...(dirOnly ? ['--dir'] : [])];
  const res = spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'false' },
  });
  if (res.status !== 0) process.exit(res.status ?? 1);

  // Bring the installers back next to the sources; unpacked apps stay in the staging folder.
  const out = path.join(desktop, 'release');
  await fs.mkdir(out, { recursive: true });
  const built = [];
  for (const entry of await fs.readdir(path.join(stage, 'release'), { withFileTypes: true })) {
    if (entry.isFile() && /\.(dmg|zip|exe|AppImage|deb|blockmap)$/.test(entry.name)) {
      await fs.copyFile(path.join(stage, 'release', entry.name), path.join(out, entry.name));
      built.push(path.join(out, entry.name));
    }
  }
  const apps = (await fs.readdir(path.join(stage, 'release'))).filter((n) => !n.includes('.') || n.endsWith('-unpacked'));
  console.log('\nRatel desktop:');
  for (const f of built) console.log(`  installer  ${f}`);
  for (const d of apps) console.log(`  app        ${path.join(stage, 'release', d)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
