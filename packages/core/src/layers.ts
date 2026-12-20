/**
 * Architectural layer of a file, inferred from its path only.
 *
 * Pure (no Node imports): the web UI imports it through `@ratel-dev/core/layers`,
 * so the impact map and the architecture view always agree on where a file belongs.
 */

export type Layer = 'ui' | 'module' | 'server' | 'data' | 'code' | 'config' | 'test' | 'package';

/** Order a request travels through: interface on top, data and outside world at the bottom. */
export const LAYER_ORDER: Layer[] = ['ui', 'module', 'server', 'data', 'code', 'package', 'config', 'test'];

const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

const DATA_DIR = /(^|\/)(services?|db|database|data|models?|entities|repositor(y|ies)|prisma|schemas?|migrations?|queries|dao)(\/|$)/;
const DATA_FILE = /(service|repository|repo|model|schema|query|queries|db|dao|entity|store)\.[cm]?[jt]sx?$/i;
const SERVER_DIR = /(^|\/)(api|apis|routes?|server|backend|middlewares?|controllers?|handlers?|graphql|trpc|infra|lambda|functions)(\/|$)/;
const SERVER_FILE = /(route|routes|router|controller|middleware|handler|server|api)\.[cm]?[jt]sx?$/i;
const MODULE_DIR = /(^|\/)(context|contexts|providers?|hooks?|stores?|state|lib|libs|utils?|helpers?|modules?|shared|core)(\/|$)/;
const MODULE_FILE = /(context|provider|slice|reducer)\.[cm]?[jt]sx?$|^use[A-Z]/;
const UI_DIR = /(^|\/)(pages?|views?|screens?|components?|layouts?|app|ui|widgets?)(\/|$)/;
const CONFIG_FILE = /\.(json|jsonc|ya?ml|toml|ini)$|^\.env(\.|$)|\.config\.[cm]?[jt]s$|^\.[\w-]+rc(\.\w+)?$|^Dockerfile$/;

export function isTestFile(p: string): boolean {
  return TEST_FILE.test(p);
}

/**
 * Heuristic from the path. When nothing matches, it is plain code: never a guess dressed as fact.
 * `kind` and `isTest` come from the analysis when it already knows them.
 */
export function layerOf(p: string, known: { kind?: 'file' | 'package' | 'config'; isTest?: boolean } = {}): Layer {
  if (known.kind === 'package' || p.startsWith('npm:')) return 'package';
  if (known.isTest ?? isTestFile(p)) return 'test';
  const slash = p.lastIndexOf('/');
  const dir = p.slice(0, slash + 1).toLowerCase();
  const file = p.slice(slash + 1);
  if (known.kind === 'config' || CONFIG_FILE.test(file)) return 'config';
  if (SERVER_DIR.test(dir) || SERVER_FILE.test(file)) return 'server';
  if (DATA_DIR.test(dir) || DATA_FILE.test(file)) return 'data';
  if (MODULE_FILE.test(file) || MODULE_DIR.test(dir)) return 'module';
  if (/\.(tsx|jsx|vue|svelte)$/.test(file) || UI_DIR.test(dir)) return 'ui';
  return 'code';
}
