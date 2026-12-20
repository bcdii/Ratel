import type { Evidence, Risk } from './api';
import { getLocale, plural, t } from './i18n';

/**
 * Risks are worded in English by the engine (the CLI and the MCP server use that text as is).
 * Each one also carries the values it was built from, so the interface can word it in the chosen language.
 */
type Text = { title: string; description: string };
type Params = Record<string, string | number>;

const str = (p: Params, k: string) => String(p[k] ?? '');
const num = (p: Params, k: string) => Number(p[k] ?? 0);

function status(s: string): string {
  return ({ added: t('added'), modified: t('modified'), renamed: t('renamed'), copied: t('copied'), 'type-changed': t('type changed'), changed: t('modified') } as Record<string, string>)[s] ?? s;
}

const RULES: Record<string, (p: Params) => Text> = {
  'contract.removed-export': (p) => ({
    title: t('Export removed: {symbol}', p),
    description: num(p, 'count')
      ? plural(num(p, 'count'), '`{symbol}` was removed from {file}, which is imported by {n} file. Any of them using it will break.', '`{symbol}` was removed from {file}, which is imported by {n} files. Any of them using it will break.', p)
      : t('`{symbol}` was removed from {file}. No internal importer found, but external consumers may rely on it.', p),
  }),
  'contract.changed-signature': (p) =>
    p.compatible
      ? {
          title: t('Signature extended (backward compatible): {symbol}', p),
          description: t('`{symbol}` in {file} only gained optional parameters. Existing callers keep working.', p),
        }
      : {
          title: t('Signature changed: {symbol}', p),
          description: `${t('The public contract of `{symbol}` ({kind}) in {file} changed.', p)} ${
            num(p, 'count') ? plural(num(p, 'count'), '{n} file imports this module.', '{n} files import this module.') : t('No internal importer found.')
          }`,
        },
  'dependency.dangling-import': (p) =>
    p.renamedTo
      ? {
          title: t('Imports still point to old path {target}', p),
          description: plural(num(p, 'count'), '{target} was renamed to {renamedTo}, but {n} file still imports the old path.', '{target} was renamed to {renamedTo}, but {n} files still import the old path.', p),
        }
      : {
          title: t('Imports point to deleted file {target}', p),
          description: plural(num(p, 'count'), '{target} was deleted, but {n} file still imports it.', '{target} was deleted, but {n} files still import it.', p),
        },
  'dependency.unresolved-import': (p) => ({
    title: t("Unresolved import '{specifier}'", p),
    description: t("{file} imports '{specifier}', which does not resolve to any file in the project.", p),
  }),
  'manifest.dependency-changed': (p) => ({
    title: t('Dependencies changed in {file}', p),
    description: `${plural(num(p, 'count'), '{n} dependency change', '{n} dependency changes')}: ${t('{added} added, {removed} removed, {updated} updated.', p)}`,
  }),
  'manifest.install-script': (p) => ({
    title: t('Install lifecycle script {change}: {name}', { ...p, change: status(str(p, 'change')) }),
    description: t('`{name}` runs automatically on install. Review it carefully: it executes on every machine that installs this package.', p),
  }),
  'manifest.lockfile-only': () => ({
    title: t('Lockfile changed without manifest change'),
    description: t('Resolved dependency versions changed while package.json did not. This may be an unintended reinstall or upgrade.'),
  }),
  'security.sensitive-file': (p) => ({
    title: t('Sensitive file {status}: {file}', { ...p, status: status(str(p, 'status')) }),
    description: t('Files like this usually hold credentials or keys and should not be created or modified by an automated change without review.'),
  }),
  'security.secret-pattern': (p) => ({
    title: t('Possible secret added in {file}', p),
    description: t('An added line looks like a credential. Secrets should come from environment or a secret manager, never from source.'),
  }),
  'code.suspicious-pattern': (p) => ({
    title: t('Patterns worth a look in {file}', p),
    description: t('Added: {patterns}.', p),
  }),
  'config.changed': (p) => ({
    title: t('Build/tooling configuration changed ({count})', p),
    description: t('Configuration changes affect how the whole project builds, tests or deploys, not just the files touched.'),
  }),
  'impact.hotspot': (p) => ({
    title: t('High fan-in file changed: {file}', p),
    description: plural(num(p, 'count'), '{n} file depends on {file} directly or transitively. Small changes here propagate widely.', '{n} files depend on {file} directly or transitively. Small changes here propagate widely.', p),
  }),
  'change.large': (p) => ({
    title: t('Large change in {file}', p),
    description: t('{count} lines changed. Large rewrites are harder to review and more likely to include unintended edits.', p),
  }),
  'tests.missing': (p) => ({
    title: t('Source changed without test changes'),
    description: plural(num(p, 'count'), '{n} source file changed and no test file was added or modified.', '{n} source files changed and no test file was added or modified.'),
  }),
  'scope.unrelated-change': (p) => ({
    title: t('Possibly out of scope: {file}', p),
    description: t('No term from the task intent appears in this file path or in the changed code, and it is not directly connected to any in-scope file. (Heuristic.)'),
  }),
};

function text(r: Risk): Text {
  const make = getLocale() === 'en' || !r.params ? undefined : RULES[r.rule];
  return make ? make(r.params!) : { title: r.title, description: r.description };
}

export const riskTitle = (r: Risk): string => text(r).title;
export const riskDescription = (r: Risk): string => text(r).description;

/** Evidence lines mix code with a few fixed words: translate the words, keep the code. */
export function evidenceDetail(e: Evidence): string {
  if (getLocale() === 'en') return e.detail;
  const d = e.detail;
  let m: RegExpExecArray | null;
  if ((m = /^(\S+) imports (\S+)$/.exec(d))) return t('{from} imports {to}', { from: m[1], to: m[2] });
  if ((m = /^before:\s*(.*)$/s.exec(d))) return `${t('before')}: ${m[1]}`;
  if ((m = /^after:\s*(.*)$/s.exec(d))) return `${t('after')}: ${m[1]}`;
  if ((m = /^status: (\S+)( \(untracked\))?$/.exec(d))) return `${t('status')}: ${status(m[1]!)}${m[2] ? ` (${t('untracked')})` : ''}`;
  if ((m = /^… and (\d+) more$/.exec(d))) return t('… and {n} more', { n: m[1] });
  if (d === 'no intent term matched; no dependency link to in-scope files') return t('no term from the request matched; no dependency link to in-scope files');
  if (/^(added|modified|renamed|copied|type-changed)$/.test(d)) return status(d);
  return d;
}
