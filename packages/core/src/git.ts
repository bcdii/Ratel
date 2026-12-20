import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ChangedFile, ChangeStatus } from './types.js';

const execFileAsync = promisify(execFile);

const MAX_BUFFER = 256 * 1024 * 1024;

/** Runs git and returns stdout. Throws on non-zero exit. */
export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd,
    maxBuffer: MAX_BUFFER,
    encoding: 'utf8',
  });
  return stdout;
}

/** Runs git and returns stdout, or undefined if the command fails. */
export async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return await git(cwd, args);
  } catch {
    return undefined;
  }
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  return (await tryGit(cwd, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true';
}

export async function gitTopLevel(cwd: string): Promise<string | undefined> {
  const top = (await tryGit(cwd, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return undefined;
  // git prints "C:/Users/..." on Windows: give back a native, canonical path like the rest of Node uses.
  try {
    return await fs.realpath(path.resolve(top));
  } catch {
    return path.resolve(top);
  }
}

export async function headSha(cwd: string): Promise<string | undefined> {
  return resolveRevision(cwd, 'HEAD');
}

export async function resolveRevision(cwd: string, rev: string): Promise<string | undefined> {
  return (await tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]))?.trim() || undefined;
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  return (await tryGit(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || undefined;
}

/** Tracked + untracked (non-ignored) files, relative to the repository root. */
export async function listGitFiles(root: string): Promise<string[]> {
  const out = await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  return [...new Set(out.split('\0').filter(Boolean))];
}

export async function listUntracked(root: string): Promise<string[]> {
  const out = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  return out.split('\0').filter(Boolean);
}

export async function readAtRevision(root: string, rev: string, file: string): Promise<string | undefined> {
  return tryGit(root, ['show', `${rev}:${file}`]);
}

const STATUS_MAP: Record<string, ChangeStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type-changed',
};

interface NumStat {
  additions: number;
  deletions: number;
  binary: boolean;
}

function parseNameStatus(out: string): Omit<ChangedFile, 'additions' | 'deletions'>[] {
  const tokens = out.split('\0');
  const result: Omit<ChangedFile, 'additions' | 'deletions'>[] = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) continue;
    const status = STATUS_MAP[code[0]!] ?? 'modified';
    if (status === 'renamed' || status === 'copied') {
      const oldPath = tokens[i++]!;
      const newPath = tokens[i++]!;
      result.push({ path: newPath, oldPath, status });
    } else {
      result.push({ path: tokens[i++]!, status });
    }
  }
  return result;
}

function parseNumStat(out: string): Map<string, NumStat> {
  const tokens = out.split('\0');
  const map = new Map<string, NumStat>();
  let i = 0;
  while (i < tokens.length) {
    const head = tokens[i++];
    if (!head) continue;
    const [a, d, p] = head.split('\t');
    let file = p;
    if (file === '' || file === undefined) {
      // rename: "add\tdel\t" \0 old \0 new
      i++; // old path
      file = tokens[i++];
    }
    if (!file) continue;
    const binary = a === '-' || d === '-';
    map.set(file, { additions: binary ? 0 : Number(a), deletions: binary ? 0 : Number(d), binary });
  }
  return map;
}

async function countLines(file: string): Promise<{ lines: number; binary: boolean }> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return { lines: 0, binary: true };
    const buf = await fs.readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return { lines: 0, binary: true };
    const text = buf.toString('utf8');
    if (text.length === 0) return { lines: 0, binary: false };
    return { lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0), binary: false };
  } catch {
    return { lines: 0, binary: false };
  }
}

/**
 * Changes in the working tree (staged + unstaged + untracked) relative to `base`.
 * When `base` is null (repository without commits), every file is reported as added.
 */
export async function getChanges(root: string, base: string | null): Promise<ChangedFile[]> {
  const changes: ChangedFile[] = [];

  if (base) {
    const [nameStatus, numStat] = await Promise.all([
      git(root, ['diff', '--name-status', '-M', '-z', base]),
      git(root, ['diff', '--numstat', '-M', '-z', base]),
    ]);
    const stats = parseNumStat(numStat);
    for (const entry of parseNameStatus(nameStatus)) {
      const s = stats.get(entry.path);
      changes.push({
        ...entry,
        additions: s?.additions ?? 0,
        deletions: s?.deletions ?? 0,
        ...(s?.binary ? { binary: true } : {}),
      });
    }
  }

  const untracked = base ? await listUntracked(root) : await listGitFiles(root);
  for (const file of untracked) {
    const { lines, binary } = await countLines(path.join(root, file));
    changes.push({
      path: file,
      status: 'added',
      untracked: true,
      additions: lines,
      deletions: 0,
      ...(binary ? { binary: true } : {}),
    });
  }

  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/** Unified diff for one changed file. Untracked files get a synthetic all-added patch. */
export async function getPatch(root: string, base: string | null, change: ChangedFile): Promise<string> {
  if (change.binary) return '';
  if (!base || change.untracked) {
    try {
      const content = await fs.readFile(path.join(root, change.path), 'utf8');
      const lines = content.split('\n');
      if (lines.at(-1) === '') lines.pop();
      return `@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => `+${l}`).join('\n') + '\n';
    } catch {
      return '';
    }
  }
  const paths = change.oldPath ? [change.oldPath, change.path] : [change.path];
  return (await tryGit(root, ['diff', '-M', base, '--', ...paths])) ?? '';
}
