# Ratel — Especificação Técnica (v0.1)

Análise de impacto de mudanças, local-first. Este documento traduz a visão do produto em decisões técnicas para o MVP.

## 1. Decisões de stack

| Tema | Decisão | Motivo |
|---|---|---|
| Linguagem | TypeScript (ESM, `NodeNext`) | Mesma linguagem do alvo inicial (projetos TS/JS) e acesso à TypeScript Compiler API |
| Runtime | Node.js ≥ 20.11 | `fs.watch` recursivo, `util.parseArgs`, `child_process` estável |
| Monorepo | npm workspaces + `tsc -b` (project references) | Sem ferramentas extras; build incremental |
| Parsing | TypeScript Compiler API (`typescript@5.9`) | `preProcessFile` para imports (rápido, determinístico) e AST para contratos. Fixado na série 5.x porque a série 7 (nativa) muda a API JS |
| Git | Binário `git` via `execFile` | Sem dependência nativa; mesmo comportamento que o usuário vê no terminal |
| Persistência | JSON em `.ratel/` dentro do projeto | Suficiente para o MVP. SQLite entra quando houver histórico/consultas entre sessões |
| Testes | Vitest com repositórios git temporários reais | Testa o comportamento ponta a ponta, sem mocks de git |
| Desktop | **A decidir** (Electron ou Tauri) | Ver §8 |

Dependências de runtime do Core: apenas `typescript`. A CLI depende só do Core.

## 2. Pacotes

```
packages/
  core/   @ratel-dev/core   motor de análise (biblioteca, sem I/O de terminal)
  cli/    @ratel-dev/cli    interface de linha de comando (`ratel`)
  mcp/    @ratel-dev/mcp    servidor MCP para agentes (`ratel-mcp`, stdio)
  server/ @ratel-dev/server API HTTP local + eventos ao vivo (SSE) + arquivos da UI
  ui/     @ratel-dev/ui     interface React + Vite (`ratel ui`)
  (futuro) desktop/  shell Electron em volta da mesma UI
```

O Core é uma biblioteca pura: CLI, servidor MCP e app desktop são clientes dele. Isso mantém o princípio "independente de agentes específicos".

## 3. Mapeamento da arquitetura conceitual → módulos

| Componente conceitual | Módulo |
|---|---|
| Repository Scanner | `core/src/scanner.ts` |
| Git Integration | `core/src/git.ts` |
| Change Engine | `core/src/git.ts` (`getChanges`, patches) + `core/src/diff.ts` |
| Dependency Engine | `core/src/dependency.ts` |
| Impact Engine | `core/src/impact.ts` |
| Protection Engine | `core/src/contracts.ts`, `core/src/manifest.ts`, `core/src/protection.ts` |
| Change Intent | `core/src/intent.ts` |
| Reporting Engine | `core/src/reporting.ts` |
| Core Engine (orquestração) | `core/src/engine.ts` |
| Local Monitoring Service | `core/src/monitor.ts` + `core/src/session.ts` |
| MCP Server / Agent Adapters | `mcp/src/server.ts` |

## 4. Pipeline de análise

```
analyze({ root, base = HEAD, intent? })
  1. root ← git toplevel (se for repositório)
  2. baseSha ← rev-parse base   (repo sem commits ⇒ tudo é "added")
  3. changes ← git diff -M baseSha (working tree) + arquivos não rastreados
  4. files ← git ls-files --cached --others --exclude-standard
  5. graph ← imports de cada arquivo fonte, resolvidos para arquivos do projeto
             (arquivos apagados/renomeados entram como "nós fantasmas" para
              que seus dependentes continuem visíveis)
  6. contracts ← exports(base) × exports(working tree) para cada arquivo alterado
  7. impact ← BFS no grafo reverso a partir dos arquivos alterados, por símbolo ao
              atravessar re-exports (4.2.1)
  8. manifests ← diff semântico de package.json (deps, scripts)
  9. scope ← intenção × arquivos alterados (se houver intenção)
 10. risks ← regras de proteção sobre tudo acima
 11. report ← resumo + evidências
```

Toda conclusão vem acompanhada de **evidência** (`Evidence`): o trecho de diff, a aresta de dependência ou a assinatura antes/depois que a justifica.

### 4.1 Resolução de imports

Ordem: built-in do Node → relativo (`./`, `../`) → `paths`/`baseUrl` do `tsconfig.json` raiz → pacote do workspace → pacote externo.
Para caminhos, tenta: o próprio caminho, extensões (`.ts .tsx .mts .cts .d.ts .js .jsx .mjs .cjs .json`), `index.*`, e o mapeamento `.js → .ts` usado com `NodeNext`.

Limitações conhecidas do MVP: `extends` de tsconfig não é seguido; `exports` condicionais de pacotes do workspace só são lidos de forma simples; imports dinâmicos com expressão não literal são ignorados.

### 4.2 Contratos

Para cada arquivo fonte alterado, extrai a "superfície pública": funções, classes (membros não privados), interfaces, types, enums, variáveis exportadas, re-exports, `export default` e CommonJS (`module.exports`, `exports.x`). Cada símbolo vira uma assinatura normalizada; o diff gera `removed`, `added` e `changed`. Mudanças só no corpo de funções **não** são mudanças de contrato.

#### 4.2.1 Re-exports (barrels)

Um arquivo que só repassa símbolos (`export { x } from`, `export * from`, `export * as ns from`, `import` seguido de `export`) não espalha o impacto para todos os seus importadores: só é afetado quem usa um símbolo que vem de um arquivo alterado. O rastreio segue cadeias de barrels, renomeações (`foo as bar`), `import type`/`export type` e entradas de pacotes do workspace, e a mudança de contrato chega ao importador final com o arquivo que declara o símbolo.

`import * as`, `import './x'`, `require` sem desestruturação e `import()` contam como uso do módulo inteiro. Se os exports de um arquivo não puderem ser listados, todos os importadores são considerados.

### 4.3 Regras de proteção (MVP)

| Regra | Severidade | Disparo |
|---|---|---|
| `contract.removed-export` | high (medium sem dependentes) | Export removido de arquivo alterado |
| `contract.changed-signature` | medium (high com ≥5 dependentes) | Assinatura de export mudou |
| `dependency.dangling-import` | high | Arquivo importa um arquivo apagado ou o caminho antigo de um renomeado |
| `dependency.unresolved-import` | high | Import relativo novo que não resolve |
| `manifest.dependency-changed` | medium | Dependência adicionada/removida/versão alterada |
| `manifest.install-script` | high | Script `preinstall/install/postinstall/prepare` novo ou alterado |
| `manifest.lockfile-only` | low | Lockfile mudou sem mudança no manifest |
| `security.sensitive-file` | critical | `.env`, chaves, certificados, credenciais alterados |
| `security.secret-pattern` | high | Linha adicionada parece um segredo |
| `code.suspicious-pattern` | low | `eval`, `new Function`, `@ts-ignore`, `.only(`, `eslint-disable` adicionados |
| `config.changed` | medium | tsconfig, bundler, lint, CI, Docker |
| `impact.hotspot` | medium | Arquivo alterado com ≥10 dependentes (diretos + transitivos) |
| `change.large` | low | Arquivo com >300 linhas alteradas |
| `tests.missing` | info | Fontes alterados sem nenhum teste alterado |
| `scope.unrelated-change` | low | Arquivo sem relação com a intenção nem com arquivos relacionados |

### 4.4 Intenção × alterações (determinístico)

A intenção é tokenizada (PT/EN, sem stopwords). Um arquivo alterado é:
- `in-scope` se termos aparecem no caminho ou nas linhas adicionadas;
- `related` se é vizinho direto (importa ou é importado) de um arquivo `in-scope`;
- `unrelated` caso contrário;
- `undetermined` para todos se nenhum termo casar com nada (evita falso positivo em massa).

É uma heurística assumida e rotulada como tal. Uma camada opcional de IA pode refinar isso depois, sem ser dependência do Core.

## 5. Change Session

```ts
interface ChangeSession {
  id: string;
  projectRoot: string;
  startedAt: string; endedAt?: string;
  base: string | null;     // HEAD no início: análises comparam contra ele,
                           // então commits feitos durante a sessão continuam visíveis
  intent?: ChangeIntent;
  events: SessionEvent[];  // started, fs.change (em lotes), analysis.completed, intent.set, stopped
  latestReport?: AnalysisReport;
}
```

Armazenada em `.ratel/sessions/<id>.json`. A pasta `.ratel/` recebe um `.gitignore` próprio com `*`, para não poluir o repositório do usuário.

## 6. Monitoramento

`startMonitor()` usa `fs.watch(root, { recursive: true })`, ignora `node_modules`, `.git`, `dist`, `.ratel` etc., agrupa eventos com debounce (padrão 800 ms) e reexecuta a análise. A análise reaproveita um cache de imports por arquivo (`mtime` + tamanho).

## 7. CLI

```
ratel scan     [path]                         estrutura, tecnologias, grafo
ratel analyze  [path] [--base rev] [--intent txt] [--format text|md|json] [--out file] [--fail-on sev]
ratel deps     <file> [path]                  dependências e dependentes de um arquivo
ratel watch    [path] [--intent txt]          inicia uma sessão monitorada
ratel sessions [path]                         lista sessões
ratel report   <sessionId> [path] [--format]  relatório da última análise da sessão
```

`--fail-on high` faz a CLI sair com código 2 se houver risco ≥ high (uso em CI/hooks).

## 8. Próximas etapas

1. ~~**Servidor MCP**~~: feito, ver [MCP.md](MCP.md).
2. **Desktop**: a UI React já existe (`ratel ui`). Falta o shell; recomendação: Electron, pois o Core roda direto no processo principal. Opções:
   - *Electron*: tudo em Node, reaproveita o Core diretamente; binário maior.
   - *Tauri*: binário pequeno; o Core rodaria como sidecar Node.
3. SQLite para histórico entre sessões.
4. Validação de contratos além de TS (OpenAPI, JSON Schema, SQL).
5. Outras linguagens via adaptadores de Dependency Engine.
