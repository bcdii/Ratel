import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { es } from '../src/locales/es.js';
import { pt } from '../src/locales/pt.js';
import { translationKeys } from './i18n-keys.js';

const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

describe.each([
  ['pt', pt],
  ['es', es],
] as const)('%s dictionary', (_, dict) => {
  const keys = translationKeys();

  it('translates every sentence of the interface', () => {
    expect([...keys.keys()].filter((k) => !(k in dict))).toEqual([]);
  });

  it('has no entries the interface no longer uses', () => {
    expect(Object.keys(dict).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('keeps the placeholders of each sentence', () => {
    expect(Object.entries(dict).filter(([en, tr]) => placeholders(en).join() !== placeholders(tr).join())).toEqual([]);
  });
});

describe('interface source', () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/components');
  const files = readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.startsWith('.'));
  // Words that are the same in every language: product and technical names.
  const SAME = /^(Ratel|beta|MIT|CLI|git|MCP|v\d[\d.]*|[+−·→/:%—–…\s\d]*)$/;

  it('has no hard-coded text outside t()', () => {
    const found: string[] = [];
    for (const f of files) {
      const src = readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      // JSX text between tags: on one line, with no code characters around it
      for (const m of src.matchAll(/(?<!=)>([^<>{}\n]*[A-Za-z]{2,}[^<>{}\n]*)</g)) {
        const text = m[1]!.trim();
        if (text && !SAME.test(text) && !/[=();'"`&|[\]]|^[,.?]/.test(text)) found.push(`${f}: ${text}`);
      }
      // JSX text alone on its line
      for (const m of src.matchAll(/^\s+([A-Z][A-Za-z ,.’…-]*[A-Za-z.…])$/gm)) {
        if (!SAME.test(m[1]!)) found.push(`${f}: ${m[1]}`);
      }
      // literal user-facing attributes
      for (const m of src.matchAll(/\b(title|aria-label|placeholder|alt)="([^"]*[A-Za-z]{2,}[^"]*)"/g)) {
        if (!SAME.test(m[2]!)) found.push(`${f}: ${m[1]}="${m[2]}"`);
      }
    }
    expect(found).toEqual([]);
  });
});
