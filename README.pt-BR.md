<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/ratel-logo-dark.svg">
    <img src="docs/brand/ratel-logo-light.svg" alt="Ratel" width="240">
  </picture>
</p>

<p align="center">
  <strong>Veja o que uma mudança realmente afeta antes de aceitá-la.</strong><br>
  Análise de impacto de mudanças, local-first, para TypeScript e JavaScript, feita para a era dos agentes de código com IA.
</p>

<p align="center">
  <a href="https://github.com/bcdii/Ratel/actions/workflows/ci.yml"><img src="https://github.com/bcdii/Ratel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@ratel-dev/cli"><img src="https://img.shields.io/npm/v/@ratel-dev/cli?label=%40ratel%2Fcli" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <img src="https://img.shields.io/badge/roda-100%25%20local-2ea44f" alt="100% local">
</p>

<p align="center">
  <a href="#começo-rápido">Começo rápido</a> ·
  <a href="#um-tour">Tour</a> ·
  <a href="#com-agentes-de-ia-mcp">Agentes de IA (MCP)</a> ·
  <a href="#o-que-o-ratel-detecta">O que detecta</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/media/monitor.png" alt="Ratel acompanhando uma mudança feita por um agente de IA: mapa de dependências, resumo da análise e riscos" width="960">
</p>

A CLI está em inglês; a interface também está disponível em português e espanhol.

## Por que o Ratel

Agentes de IA alteram dez arquivos em um minuto. O diff mostra **o que** mudou, mas não **o que mais isso quebra**: o arquivo que importa uma função cuja assinatura acabou de mudar, o `.env` com uma chave real que entrou junto, a configuração de autenticação que não tinha nada a ver com a tarefa.

O Ratel acompanha o seu working tree e, a cada arquivo salvo, responde três perguntas com evidências:

1. **O que mudou?** Arquivos, linhas e contratos públicos (exports e suas assinaturas).
2. **O que isso afeta?** Todo arquivo que importa um arquivo alterado, direta ou indiretamente.
3. **O que merece atenção?** Contratos quebrados, segredos, arquivos sensíveis, configurações arriscadas e mudanças fora do escopo do pedido.

Cada conclusão aponta a evidência: a linha do diff, a aresta de import ou a assinatura antes e depois. O Ratel não usa IA para julgar o seu código. É análise estática determinística sobre o git: a mesma mudança sempre dá a mesma resposta.

## Começo rápido

Dentro de qualquer repositório git, com Node.js 20.11+ e git instalados:

```bash
npx @ratel-dev/cli ui .        # interface ao vivo no navegador (http://localhost:4319)
npx @ratel-dev/cli analyze .   # a mesma análise no terminal
```

Altere alguns arquivos, ou deixe o seu agente de IA fazer isso, e veja a análise se atualizar a cada salvamento.

A interface fala **inglês, português e espanhol**: ela segue o idioma do navegador, e **Configurações › Idioma** troca o idioma. A CLI e o servidor MCP continuam em inglês.

## Instalação

O Ratel roda no **macOS, Windows e Linux**. Escolha a forma que combina com você:

| | macOS | Windows | Linux |
|---|---|---|---|
| **CLI + interface web** (npm) | `npm i -g @ratel-dev/cli` | `npm i -g @ratel-dev/cli` | `npm i -g @ratel-dev/cli` |
| **App desktop** ([releases](https://github.com/bcdii/Ratel/releases/latest)) | `.dmg` para Apple Silicon ou Intel | instalador `setup.exe` ou `.exe` portátil | `.AppImage` ou `.deb` |
| **Pelo código-fonte** | `git clone` + `npm install` + `npm start` | igual | igual |

Com o pacote npm instalado, rode `ratel ui` dentro de um projeto, ou `ratel --help` para ver todos os comandos. Sem instalar nada, `npx @ratel-dev/cli <comando>` funciona do mesmo jeito.

**Requisitos:** [Node.js](https://nodejs.org) 20.11 ou mais novo (dispensável no app desktop) e o [git](https://git-scm.com/downloads) no `PATH`. No Windows, isso significa o [Git for Windows](https://git-scm.com/download/win).

<details>
<summary>Observações por sistema</summary>

- **macOS:** o app desktop ainda não é notarizado, então na primeira vez o macOS avisa que não pode verificar o Ratel. Clique em **OK**, abra **Ajustes do Sistema › Privacidade e Segurança**, role até o fim e clique em **Abrir Mesmo Assim** ao lado do aviso sobre o Ratel.
- **Windows:** o instalador ainda não é assinado. Se o SmartScreen aparecer, escolha **Mais informações › Executar assim mesmo**. Os arquivos abrem no VS Code quando o comando `code` existe; senão, no app padrão (defina `RATEL_EDITOR`, por exemplo `cursor -g`, para outro editor).
- **Linux:** torne o AppImage executável (`chmod +x Ratel-*.AppImage`) ou instale o `.deb` com `sudo apt install ./Ratel-*.deb`. O botão **Choose folder…** usa o `zenity` ou o `kdialog`, se instalados; senão, use o navegador de pastas ou cole o caminho. Só as pastas de código são monitoradas, então o `node_modules` não consome o limite do inotify.

</details>

### Pelo código-fonte

```bash
git clone https://github.com/bcdii/Ratel.git
cd Ratel
npm install
npm start                          # compila e abre a interface (escolha o projeto nela)
npm start -- /caminho/do/projeto   # ... ou já abre um projeto
npm run desktop                    # o app desktop
npm run desktop:dist               # gera o instalador do seu sistema em packages/desktop/release
```

## Como funciona

1. **Inicie uma sessão** com o que foi pedido: "Adicionar cupons de desconto no checkout". Um agente pode fazer isso por você via [MCP](#com-agentes-de-ia-mcp).
2. **O Ratel acompanha cada salvamento**, refazendo a análise em cerca de 100 ms num projeto típico. Ele cruza o diff do git, o grafo de imports do projeto inteiro, os contratos exportados antes e depois e as regras de proteção.
3. **Você revisa e decide.** Aprovar registra a sua decisão para aquele conjunto exato de alterações. Nada é commitado, e qualquer nova edição pede outra revisão.

## Um tour

### Monitor: a mudança inteira numa tela

O que foi pedido ao lado do que foi implementado, o mapa de dependências da mudança, os riscos e o diff. Arquivos alterados fora do escopo do pedido são destacados ([imagem acima](#por-que-o-ratel)).

### Mapa de impacto: por que cada arquivo é afetado

<img src="docs/media/impact-map.png" alt="Mapa de impacto com o painel explicando por que cart.ts pode quebrar" width="960">

Os arquivos alterados ficam no centro, o que eles usam à esquerda e tudo que depende deles à direita. Clique em um arquivo para ver **por que** ele está ligado à mudança, quais funções estão envolvidas, o que pode acontecer e onde ele é usado no código.

### Alterações: contratos, não só linhas

<img src="docs/media/diff.png" alt="Diff de price.ts com a assinatura de formatPrice antes e depois" width="960">

Acima do diff, o Ratel mostra quando uma função exportada mudou de assinatura e se a mudança é compatível (só ganhou parâmetros opcionais) ou não.

### Riscos: ordenados e com evidência

<img src="docs/media/risks.png" alt="Lista de riscos ordenada por severidade" width="960">

De crítico a informativo, cada um com a regra que o gerou e a evidência exata. Segredos sempre aparecem mascarados.

### Arquitetura: onde a mudança chega

<img src="docs/media/architecture.png" alt="Visão de arquitetura mostrando as camadas que a mudança alcança" width="960">

O Ratel infere as camadas do projeto (interface, serviços, dados, configuração, testes…) pelo caminho dos arquivos e destaca as que a mudança atual alcança.

## A CLI

```bash
ratel ui [caminho]                 # interface web (porta 4319, ou a próxima livre)
ratel analyze [caminho]            # analisa as alterações atuais contra o HEAD
ratel analyze . --intent "Adicionar cupons de desconto no checkout"
ratel analyze . --format md --out impact.md --fail-on high   # sai com código 2 se houver risco >= high
ratel watch . --intent "Refatorar o carrinho"                # reanalisa a cada alteração até Ctrl+C
ratel deps src/billing/price.ts    # quem depende de um arquivo
ratel scan [caminho]               # estrutura do projeto e grafo de dependências
ratel sessions / ratel report <id> # sessões anteriores e seus relatórios
```

O `--fail-on` transforma o Ratel num portão de qualidade no CI: `npx @ratel-dev/cli analyze . --base origin/main --fail-on high`. Veja um exemplo de saída no [README em inglês](README.md#the-cli).

## Com agentes de IA (MCP)

O Ratel inclui um servidor MCP: agentes de código informam o que foi pedido e consultam o impacto das próprias alterações antes de dizer que terminaram.

```bash
claude mcp add ratel -- npx -y @ratel-dev/mcp
```

O agente abre uma sessão com o seu pedido, verifica os dependentes antes de mexer em código compartilhado e roda `ratel_analyze` antes de concluir, corrigindo ou justificando riscos altos e críticos. Você acompanha a mesma sessão ao vivo na interface. A configuração para Cursor, Claude Desktop e outros clientes está em [docs/MCP.pt-BR.md](docs/MCP.pt-BR.md).

## O que o Ratel detecta

| Área | O que encontra |
|---|---|
| **Contratos** | Exports removidos; assinaturas alteradas de funções, classes e constantes, separando mudanças compatíveis (novos parâmetros opcionais) das que quebram; severidade maior quando outros arquivos importam o módulo |
| **Impacto** | Arquivos afetados direta e transitivamente, com a cadeia de imports até cada um; imports apontando para arquivo apagado ou renomeado; imports novos que não resolvem |
| **Segredos** | Tokens da AWS, GitHub, Slack, Stripe, Google e npm, chaves privadas, API keys `sk-`, credenciais fixas no código e credenciais `CHAVE=valor` em `.env`, YAML e outros arquivos de configuração |
| **Arquivos sensíveis** | `.env*`, chaves e certificados, `.npmrc`, arquivos de credenciais e segredos |
| **Dependências e configuração** | Dependências novas ou alteradas, scripts de instalação (`postinstall`…), configurações de build, lint, CI e Docker |
| **Escopo** | Mudanças sem ligação com o pedido, pelos termos e pelo grafo de imports (uma heurística, e identificada como tal) |
| **Higiene** | Código alterado sem mudança nos testes, `eval`, `@ts-ignore`, regras de lint desativadas, testes com `.only`/`.skip`, processos filhos |

A resolução de dependências entende imports relativos, `paths` do tsconfig, pacotes do workspace, `.js → .ts` (NodeNext), `require` do CommonJS e `import()` dinâmico.

**Linguagens:** a análise de dependências e contratos cobre **TypeScript e JavaScript**. Alterações em qualquer outro arquivo continuam listadas e verificadas quanto a segredos, arquivos sensíveis e escopo.

## Privacidade

- Tudo roda na sua máquina. Nenhum código, metadado ou telemetria é enviado para lugar nenhum.
- A interface escuta só em `127.0.0.1`, recusa requisições com outro `Host` (proteção contra DNS rebinding) e só aceita escrita em `application/json`.
- Sessões e decisões ficam em `<projeto>/.ratel/`, que recebe um `.gitignore` próprio. O `.gitignore` do seu repositório nunca é alterado.

## App desktop (beta)

A mesma interface numa janela nativa, com o servidor rodando dentro do app. Baixe a versão do seu sistema na [última release](https://github.com/bcdii/Ratel/releases/latest) ou gere pelo código-fonte com `npm run desktop:dist`. **File › Open Project…** abre outro repositório, e **File › Open in Browser** mostra a mesma sessão no navegador.

## Desenvolvimento

```bash
npm install
npm run dev                          # modo desenvolvimento: tsc + API + Vite com hot reload
npm run dev -- /caminho/do/projeto   # ... analisando outro projeto
npm run build                        # tsc -b + vite build
npm test                             # vitest, com repositórios git temporários reais
```

Para ter o comando `ratel` global a partir do clone: `npm link -w @ratel-dev/cli`. As notas de design estão em [docs/SPEC.md](docs/SPEC.md).

Issues e pull requests são bem-vindos: veja o [CONTRIBUTING.md](CONTRIBUTING.md) (em inglês). Para problemas de segurança, veja o [SECURITY.md](SECURITY.md).

## Licença

[MIT](LICENSE)
