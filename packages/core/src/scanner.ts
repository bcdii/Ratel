import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { currentBranch, gitTopLevel, headSha, isGitRepo, listGitFiles } from './git.js';
import type { ProjectInfo } from './types.js';
import { isSourceFile, toPosix } from './util.js';

export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.ratel',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.vite',
  '.svelte-kit',
]);

/** macOS metadata files (AppleDouble on non-APFS volumes, Finder). */
const OS_JUNK = /^(\._.*|\.DS_Store)$/;

export function isIgnoredPath(rel: string): boolean {
  return rel.split('/').some((segment) => IGNORED_DIRS.has(segment) || OS_JUNK.test(segment));
}

async function walk(root: string, rel: string, out: string[]): Promise<void> {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  for (const entry of entries) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) await walk(root, child, out);
    } else if (entry.isFile() && !OS_JUNK.test(entry.name)) {
      out.push(child);
    }
  }
}

/** Resolves the analysis root: the git top-level when inside a repository, otherwise the path itself. */
export async function resolveProjectRoot(input: string): Promise<string> {
  const abs = path.resolve(input);
  const top = await gitTopLevel(abs);
  return top ? path.resolve(top) : abs;
}

/** Files that currently exist in the project (respects .gitignore when in a git repo). */
export async function listProjectFiles(root: string): Promise<string[]> {
  let files: string[];
  if (await isGitRepo(root)) {
    files = (await listGitFiles(root)).filter((f) => existsSync(path.join(root, f)));
  } else {
    files = [];
    await walk(root, '', files);
  }
  return files.map(toPosix).filter((f) => !isIgnoredPath(f)).sort();
}

const TECH_BY_PACKAGE: Record<string, string> = {
  react: 'React',
  vue: 'Vue',
  svelte: 'Svelte',
  next: 'Next.js',
  nuxt: 'Nuxt',
  '@angular/core': 'Angular',
  express: 'Express',
  fastify: 'Fastify',
  '@nestjs/core': 'NestJS',
  koa: 'Koa',
  hono: 'Hono',
  vite: 'Vite',
  webpack: 'Webpack',
  electron: 'Electron',
  '@tauri-apps/api': 'Tauri',
  vitest: 'Vitest',
  jest: 'Jest',
  mocha: 'Mocha',
  '@playwright/test': 'Playwright',
  prisma: 'Prisma',
  '@prisma/client': 'Prisma',
  'drizzle-orm': 'Drizzle',
  typeorm: 'TypeORM',
  graphql: 'GraphQL',
  '@modelcontextprotocol/sdk': 'MCP SDK',
  tailwindcss: 'Tailwind CSS',
};

const LOCKFILES: Record<string, string> = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
  'package-lock.json': 'npm',
};

export async function scanProject(input: string): Promise<ProjectInfo> {
  const root = await resolveProjectRoot(input);
  const gitRepo = await isGitRepo(root);
  const files = await listProjectFiles(root);
  const technologies = new Set<string>();

  const exts = new Set(files.map((f) => path.extname(f)));
  if (exts.has('.ts') || exts.has('.tsx') || files.includes('tsconfig.json')) technologies.add('TypeScript');
  if (exts.has('.js') || exts.has('.jsx') || exts.has('.mjs') || exts.has('.cjs')) technologies.add('JavaScript');

  let name = path.basename(root);
  for (const manifest of files.filter((f) => f.endsWith('package.json'))) {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, manifest), 'utf8')) as Record<string, unknown>;
      if (manifest === 'package.json' && typeof pkg.name === 'string') name = pkg.name;
      for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const deps = pkg[section];
        if (deps && typeof deps === 'object') {
          for (const dep of Object.keys(deps)) {
            const tech = TECH_BY_PACKAGE[dep];
            if (tech) technologies.add(tech);
          }
        }
      }
    } catch {
      // malformed manifest: ignore for detection purposes
    }
  }

  let packageManager: string | undefined;
  for (const [lock, pm] of Object.entries(LOCKFILES)) {
    if (files.includes(lock)) {
      packageManager = pm;
      break;
    }
  }

  const branch = gitRepo ? await currentBranch(root) : undefined;
  const head = gitRepo ? await headSha(root) : undefined;

  return {
    root,
    name,
    isGitRepo: gitRepo,
    ...(branch ? { branch } : {}),
    ...(head ? { head } : {}),
    ...(packageManager ? { packageManager } : {}),
    technologies: [...technologies].sort(),
    fileCount: files.length,
    sourceFileCount: files.filter(isSourceFile).length,
    files,
  };
}
