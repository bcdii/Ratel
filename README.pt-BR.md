<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/ratel-logo-dark.svg">
    <img src="docs/brand/ratel-logo-light.svg" alt="Ratel" width="240">
  </picture>
</p>

# Ratel

**Destemido com o que a IA muda.** Uma ferramenta open source e local-first que mostra o que mudou em um projeto, o que isso afeta e o que merece atenção.

> A IA pode escrever o código. O Ratel ajuda a entender o que mudou, o que foi afetado e o que merece atenção.

[Read in English](README.md)

> [!NOTE]
> **Suporta projetos TypeScript e JavaScript** (ESM, CommonJS, `paths` do tsconfig, workspaces). Alterações em qualquer arquivo são listadas e verificadas quanto a segredos, arquivos sensíveis e escopo, mas a análise de dependências e contratos cobre só TS/JS por enquanto.

## Começo rápido

Dentro de qualquer repositório git:

```bash
npx @ratel/cli analyze .   # o que mudou, o que isso afeta e os riscos
npx @ratel/cli ui .        # o mesmo, ao vivo, no navegador
```

Com agentes (MCP): `claude mcp add ratel -- npx -y @ratel/mcp`. A interface e a CLI estão em inglês.

## O que está incluído


- **Core Engine** (`@ratel/core`): scanner, integração Git, grafo de dependências TS/JS, análise de impacto, contratos (exports), regras de proteção, intenção × alterações, sessões, monitoramento e relatórios.
- **CLI** (`@ratel/cli`).
- **Servidor MCP** (`@ratel/mcp`): agentes informam a intenção da tarefa e consultam o impacto das próprias alterações. Veja [docs/MCP.md](docs/MCP.md).
- **Interface web local** (`@ratel/ui` + `@ratel/server`): `ratel ui` abre no navegador as sessões, resumo, diff anotado, dependências, riscos e histórico, atualizando ao vivo.
- **App desktop** (`@ratel/desktop`, Electron, **beta**): a mesma interface numa janela nativa, com o servidor rodando dentro do app.

## Uso

```bash
npm install
npm start                          # compila e abre a interface vazia: você escolhe o projeto nela
npm start -- /caminho/do/projeto   # ... ou já abre direto um projeto
```

`npm start` abre `http://localhost:4319` (ou a próxima porta livre, se ela estiver ocupada). `Ctrl+C` encerra.

Sem um caminho, o Ratel reabre o último projeto usado (se ele ainda existir). Para começar sem nenhum, use `ratel ui --empty`. Para trocar de projeto depois, clique no nome do projeto no topo da barra lateral. A janela **Abrir projeto** oferece:

- **Escolher pasta…**: o seletor de pastas do macOS;
- um navegador de pastas, que mostra primeiro os repositórios git;
- um campo para colar o caminho;
- os projetos recentes, guardados em `~/.ratel/recent.json` (ou em `$RATEL_CONFIG_DIR`).

A pasta precisa ser um repositório git. Uma subpasta também funciona: o Ratel sobe até a raiz do repositório.

### No navegador ou no desktop (beta)

São a mesma interface e o mesmo servidor local; muda só onde ela aparece.

```bash
npm start                              # navegador: http://localhost:4319
npm run desktop                        # janela nativa (Electron)
npm run desktop -- /caminho/do/projeto # ... já abrindo um projeto
npm run desktop:dist                   # gera o instalador em packages/desktop/release (.dmg/.zip no macOS)
```

No app desktop:

- o servidor sobe dentro do próprio app, em `127.0.0.1` numa porta aleatória, e a janela só exibe esse endereço; links externos abrem no navegador do sistema;
- **Arquivo › Abrir projeto…** (`⌘O`) usa o seletor de pastas nativo; **Arquivo › Abrir no navegador** (`⇧⌘B`) abre a mesma sessão no navegador;
- tamanho e posição da janela ficam em `~/.ratel/desktop-window.json`; os projetos recentes são os mesmos do modo navegador;
- abrir o app de novo só traz a janela existente para frente.

O instalador gerado não é assinado: em outro Mac, abra pela primeira vez com clique direito › **Abrir**. Para gerar para Windows ou Linux, rode `npm run desktop:dist` nesse sistema. O empacotamento é feito numa pasta temporária do sistema (discos externos em exFAT não guardam os links simbólicos de um `.app`), e só os instaladores voltam para `packages/desktop/release`.

```bash
# interface visual (abre o navegador em http://localhost:4319)
ratel ui /caminho/do/projeto

# estrutura do projeto e grafo de dependências
node packages/cli/dist/index.js scan /caminho/do/projeto

# analisa as alterações atuais contra HEAD
node packages/cli/dist/index.js analyze /caminho/do/projeto --intent "Exigir senha forte no cadastro"

# relatório em Markdown; falha (exit 2) se houver risco >= high
node packages/cli/dist/index.js analyze . --format md --out impact.md --fail-on high

# sessão monitorada: reanalisa a cada alteração até Ctrl+C
node packages/cli/dist/index.js watch . --intent "Refatorar o carrinho"

# quem depende de um arquivo
node packages/cli/dist/index.js deps src/billing/price.ts
```

Para ter o comando `ratel` global durante o desenvolvimento: `npm link -w @ratel/cli` (ou um link simbólico de `packages/cli/dist/index.js` para uma pasta do seu PATH, como `~/.local/bin/ratel`).

A interface escuta só em `127.0.0.1`, recusa requisições com outro `Host` (proteção contra DNS rebinding) e só aceita escrita com `application/json`.

### Com agentes (MCP)

```bash
claude mcp add ratel -- npx -y @ratel/mcp
```

Detalhes e outros clientes em [docs/MCP.pt-BR.md](docs/MCP.pt-BR.md).

## O que é detectado

| Pilar | Exemplos |
|---|---|
| Dependency Intelligence | imports relativos, `paths` do tsconfig, pacotes do workspace, `.js → .ts` (NodeNext), CommonJS e `import()` |
| Change Impact Analysis | arquivos afetados direta e transitivamente, com a cadeia de imports que leva a cada um |
| Change Protection | export removido ou assinatura alterada (separando mudanças compatíveis), import apontando para arquivo apagado ou renomeado, import novo que não resolve, `.env`/chaves, segredos no diff, scripts de instalação, dependências, configs de build/CI, arquivos com muitos dependentes, mudanças fora do escopo da intenção |

Toda conclusão vem com **evidência**: trecho do diff com número da linha, aresta de dependência ou assinatura antes/depois.

## Desenvolvimento

```bash
npm run dev                          # modo desenvolvimento (abre o navegador)
npm run dev -- /caminho/do/projeto   # ... analisando outro projeto
npm run build                        # tsc -b + vite build da interface
npm test                             # vitest (usa repositórios git temporários reais)
```

`npm run dev` sobe três processos com saída identificada:

- `[tsc]` recompila core/server/cli/mcp a cada alteração (só mostra erros);
- `[api]` a API do Ratel, reiniciada automaticamente quando o código compilado muda;
- `[ui]` o Vite, com hot reload da interface e proxy de `/api` para a API.

O `tsc` observa pastas em vez de arquivos individuais (`--watchFile useFsEventsOnParentDirectory`): em volumes exFAT, como SSDs externos, a observação por arquivo perde edições.

Os dados de sessão ficam em `<projeto>/.ratel/`, que recebe um `.gitignore` próprio. O `.gitignore` do seu repositório nunca é alterado.

## Licença

[MIT](LICENSE)
