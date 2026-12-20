import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface Fixture {
  root: string;
  write(file: string, content: string): void;
  remove(file: string): void;
  git(...args: string[]): string;
  commit(message?: string): void;
  cleanup(): void;
}

export function createRepo(files: Record<string, string> = {}, { commit = true } = {}): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'ratel-test-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=ratel', '-c', 'user.email=ratel@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  const write = (file: string, content: string) => {
    const abs = path.join(root, file);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  git('init', '-q', '-b', 'main');
  for (const [f, c] of Object.entries(files)) write(f, c);
  const fixture: Fixture = {
    root,
    write,
    remove: (file) => rmSync(path.join(root, file)),
    git,
    commit: (message = 'commit') => {
      git('add', '-A');
      git('commit', '-q', '-m', message);
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  if (commit && Object.keys(files).length) fixture.commit('initial');
  return fixture;
}
