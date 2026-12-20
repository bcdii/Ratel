import type { ParsedPatch } from './diff.js';
import type { ChangedFile, ChangeIntent, DependencyGraph, ScopeAssessment } from './types.js';
import { tokenize, unique } from './util.js';

const STOPWORDS = new Set([
  // en
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'should', 'make', 'add', 'fix', 'update', 'change',
  'remove', 'create', 'use', 'new', 'all', 'can', 'not', 'are', 'was', 'its', 'also', 'please', 'only', 'some', 'have',
  'has', 'will', 'more', 'less', 'file', 'files', 'code', 'function', 'feature', 'implement', 'support', 'there', 'their',
  'them', 'then', 'than', 'out', 'just', 'like', 'need', 'needs', 'want', 'bug', 'issue',
  // pt
  'que', 'para', 'com', 'uma', 'um', 'por', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'como', 'mais', 'menos', 'quando',
  'deve', 'fazer', 'adicionar', 'corrigir', 'atualizar', 'alterar', 'remover', 'criar', 'usar', 'novo', 'nova', 'todos',
  'todas', 'tambem', 'apenas', 'algum', 'alguma', 'tem', 'ser', 'esta', 'este', 'isso', 'essa', 'esse', 'arquivo',
  'arquivos', 'codigo', 'funcao', 'implementar', 'suporte', 'precisa', 'quero', 'favor', 'onde', 'sobre', 'entre', 'seu',
  'sua', 'nao', 'sem', 'sim', 'ainda', 'cada', 'pode', 'tela', 'problema',
]);

/**
 * Intents are often written in Portuguese while code uses English identifiers.
 * A small deterministic glossary bridges the most common development terms.
 */
const GLOSSARY: Record<string, string[]> = {
  senha: ['password', 'pass', 'pwd'],
  cadastro: ['signup', 'register', 'registration'],
  cadastrar: ['signup', 'register'],
  registro: ['register', 'registration', 'record'],
  usuario: ['user', 'account'],
  conta: ['account'],
  entrar: ['login', 'signin'],
  sair: ['logout', 'signout'],
  autenticacao: ['auth', 'authentication'],
  autorizacao: ['auth', 'authorization', 'permission'],
  permissao: ['permission', 'role'],
  validacao: ['validate', 'validation', 'validator'],
  validar: ['validate', 'validation'],
  pagamento: ['payment', 'pay', 'billing', 'checkout'],
  cobranca: ['billing', 'charge', 'invoice'],
  fatura: ['invoice', 'billing'],
  preco: ['price', 'pricing'],
  carrinho: ['cart'],
  pedido: ['order'],
  produto: ['product', 'item'],
  estoque: ['stock', 'inventory'],
  cliente: ['customer', 'client'],
  endereco: ['address'],
  busca: ['search', 'query'],
  pesquisa: ['search'],
  filtro: ['filter'],
  pagina: ['page'],
  botao: ['button'],
  formulario: ['form'],
  campo: ['field', 'input'],
  lista: ['list'],
  tabela: ['table'],
  configuracao: ['config', 'settings'],
  configuracoes: ['config', 'settings'],
  notificacao: ['notification', 'notify'],
  mensagem: ['message'],
  erro: ['error'],
  relatorio: ['report'],
  imagem: ['image'],
  banco: ['database', 'db'],
  tema: ['theme'],
  idioma: ['locale', 'i18n', 'language'],
  traducao: ['translation', 'i18n'],
  teste: ['test', 'spec'],
  testes: ['test', 'spec'],
  perfil: ['profile'],
  email: ['email', 'mail'],
};

export function intentTerms(intent: ChangeIntent): string[] {
  const text = [intent.request, ...(intent.goals ?? [])].join(' ');
  const base = tokenize(text).filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
  return unique(base.flatMap((t) => [t, ...(GLOSSARY[t] ?? [])]));
}

/** Loose match tolerant to plural/suffix variations (user/users, login/logins, valida/validation). */
function termMatches(term: string, token: string): boolean {
  if (term === token) return true;
  if (term.length < 4 || token.length < 4) return false;
  const stem = (w: string) => w.slice(0, Math.max(4, w.length - 3));
  return token.startsWith(stem(term)) || term.startsWith(stem(token));
}

function matchTerms(terms: string[], tokens: Set<string>): string[] {
  return terms.filter((t) => [...tokens].some((tok) => termMatches(t, tok)));
}

/**
 * Deterministic, heuristic comparison between the task intent and the changed files.
 * A file is in scope when intent terms appear in its path, its added lines or the
 * surrounding diff context (enclosing function names);
 * related when it directly imports or is imported by an in-scope file.
 */
export function assessScope(
  intent: ChangeIntent,
  changes: ChangedFile[],
  graph: DependencyGraph,
  patches: Map<string, ParsedPatch>,
): ScopeAssessment[] {
  const terms = intentTerms(intent);
  const result = new Map<string, ScopeAssessment>();

  for (const c of changes) {
    const pathTokens = new Set(tokenize(c.path));
    if (c.oldPath) for (const t of tokenize(c.oldPath)) pathTokens.add(t);
    const contentTokens = new Set<string>();
    const patch = patches.get(c.path);
    const texts = [...(patch?.added.map((l) => l.text) ?? []), ...(patch?.context ?? [])];
    for (const text of texts) for (const t of tokenize(text)) contentTokens.add(t);
    const matched = unique([...matchTerms(terms, pathTokens), ...matchTerms(terms, contentTokens)]);
    result.set(c.path, { file: c.path, verdict: matched.length ? 'in-scope' : 'unrelated', matchedTerms: matched });
  }

  const inScope = [...result.values()].filter((r) => r.verdict === 'in-scope').map((r) => r.file);
  if (inScope.length === 0) {
    return [...result.values()].map((r) => ({ ...r, verdict: 'undetermined' as const }));
  }

  const inScopeSet = new Set(inScope);
  for (const e of graph.edges) {
    for (const [a, b] of [
      [e.from, e.to],
      [e.to, e.from],
    ] as const) {
      const r = result.get(a);
      if (r && r.verdict === 'unrelated' && inScopeSet.has(b)) {
        r.verdict = 'related';
        r.relatedTo = b;
      }
    }
  }
  return [...result.values()];
}
