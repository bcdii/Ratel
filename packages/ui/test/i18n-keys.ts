import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.') || e.name === 'locales') return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const STRING = String.raw`'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"`;
const unescape = (m: RegExpExecArray, i: number) => (m[i] ?? m[i + 1] ?? '').replace(/\\(['"\\])/g, '$1');

/** Every sentence passed to t(), tr() or plural() in the interface source. */
export function translationKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const file of files(SRC)) {
    // Comments may quote calls as examples: they are not keys.
    const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const rel = path.relative(SRC, file);
    for (const m of src.matchAll(new RegExp(String.raw`\b(?:t|tr)\(\s*(?:${STRING})`, 'g'))) keys.set(unescape(m as RegExpExecArray, 1), rel);
    // tr(cond ? 'a' : 'b', …) and t(cond ? 'a' : 'b')
    for (const m of src.matchAll(new RegExp(String.raw`\b(?:t|tr)\([^()'"]*\?\s*(?:${STRING})\s*:\s*(?:${STRING})`, 'g'))) {
      keys.set(unescape(m as RegExpExecArray, 1), rel);
      keys.set(unescape(m as RegExpExecArray, 3), rel);
    }
    for (const m of src.matchAll(new RegExp(String.raw`\bplural\((?:[^,()]|\([^()]*\))+,\s*(?:${STRING})\s*,\s*(?:${STRING})`, 'g'))) {
      keys.set(unescape(m as RegExpExecArray, 1), rel);
      keys.set(unescape(m as RegExpExecArray, 3), rel);
    }
  }
  return keys;
}
