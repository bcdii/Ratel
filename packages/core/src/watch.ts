import { watch, type FSWatcher } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isIgnoredPath } from './scanner.js';
import { toPosix } from './util.js';

export interface TreeWatcher {
  close(): void;
}

export interface WatchTreeOptions {
  /** Called with the project-relative, forward-slash path of every changed file or folder that is not ignored. */
  onChange(rel: string): void;
  onError?(error: unknown): void;
  /** Upper bound of folders watched on Linux, where each folder needs its own watcher. Default: 4000. */
  maxDirs?: number;
  /** Defaults to "recursive" on macOS and Windows, "per-folder" on Linux. */
  strategy?: 'recursive' | 'per-folder';
}

/**
 * Watches a project tree for changes, skipping node_modules, build output and the other ignored folders.
 *
 * macOS and Windows have native recursive watching, which is cheap. On Linux, Node emulates it with one
 * inotify watch per folder, including every folder inside node_modules, which exhausts the system limit
 * on real projects. There each relevant folder is watched on its own, and new folders are picked up as
 * they appear.
 */
export function watchTree(root: string, options: WatchTreeOptions): TreeWatcher {
  const report = (rel: string) => {
    if (rel && !isIgnoredPath(rel)) options.onChange(rel);
  };
  const fail = (e: unknown) => options.onError?.(e);

  const strategy = options.strategy ?? (process.platform === 'linux' ? 'per-folder' : 'recursive');
  if (strategy === 'recursive') {
    const watcher = watch(root, { recursive: true }, (_event, filename) => {
      if (filename) report(toPosix(filename.toString()));
    });
    watcher.on('error', fail);
    return { close: () => watcher.close() };
  }

  const maxDirs = options.maxDirs ?? 4000;
  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  let warned = false;

  const add = async (rel: string): Promise<void> => {
    if (closed || watchers.has(rel) || (rel && isIgnoredPath(rel))) return;
    if (watchers.size >= maxDirs) {
      if (!warned) fail(new Error(`Watching only the first ${maxDirs} folders of ${root}; changes deeper in the tree may be missed.`));
      warned = true;
      return;
    }
    const abs = rel ? path.join(root, rel) : root;
    let watcher: FSWatcher;
    try {
      watcher = watch(abs, (_event, filename) => {
        if (!filename) return;
        const child = rel ? `${rel}/${toPosix(filename.toString())}` : toPosix(filename.toString());
        report(child);
        // A new folder (created, moved in or restored by git) needs a watcher of its own.
        void fs
          .stat(path.join(root, child))
          .then((s) => (s.isDirectory() ? addTree(child) : undefined))
          .catch(() => {
            // deleted: its watcher closes itself with an error, handled below
          });
      });
    } catch {
      return; // vanished or unreadable folder: nothing to watch
    }
    watcher.on('error', () => {
      watcher.close();
      watchers.delete(rel);
    });
    watchers.set(rel, watcher);
  };

  const addTree = async (rel: string): Promise<void> => {
    await add(rel);
    let entries;
    try {
      entries = await fs.readdir(rel ? path.join(root, rel) : root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory()) await addTree(rel ? `${rel}/${e.name}` : e.name);
  };

  void addTree('').catch(fail);
  return {
    close() {
      closed = true;
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
  };
}
