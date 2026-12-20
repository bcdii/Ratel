import type { ManifestChange } from './types.js';

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

function parse(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function asRecord(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, String(val)]));
}

function diffSection(file: string, section: string, before: Record<string, string>, after: Record<string, string>): ManifestChange[] {
  const out: ManifestChange[] = [];
  for (const [name, b] of Object.entries(before)) {
    const a = after[name];
    if (a === undefined) out.push({ file, section, name, change: 'removed', before: b });
    else if (a !== b) out.push({ file, section, name, change: 'changed', before: b, after: a });
  }
  for (const [name, a] of Object.entries(after)) {
    if (!(name in before)) out.push({ file, section, name, change: 'added', after: a });
  }
  return out;
}

/** Semantic diff of a package.json: dependency sections and scripts. */
export function diffPackageJson(file: string, before: string | undefined, after: string | undefined): ManifestChange[] {
  const b = parse(before);
  const a = parse(after);
  const changes: ManifestChange[] = [];
  for (const section of [...DEP_SECTIONS, 'scripts']) {
    changes.push(...diffSection(file, section, asRecord(b[section]), asRecord(a[section])));
  }
  return changes;
}

export const INSTALL_SCRIPTS = new Set(['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'preprepare', 'postprepare']);

export const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'npm-shrinkwrap.json']);
