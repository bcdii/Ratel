# Ratel MCP Server

[Read in English](MCP.md)

O servidor MCP permite que agentes de desenvolvimento (Claude Code, Cursor, Claude Desktop, ou qualquer cliente MCP) informem ao Ratel **a intenção da tarefa** e consultem o impacto das próprias alterações antes de concluir o trabalho.

Roda localmente via stdio. Nenhum código sai da máquina.

## Ferramentas

| Ferramenta | Quando o agente usa | Efeito |
|---|---|---|
| `ratel_start_session` | No início da tarefa | Abre uma Change Session com a intenção (pedido original), inicia o monitoramento e avisa sobre alterações que já existiam antes |
| `ratel_check_impact` | Antes de editar módulos compartilhados | Dependentes diretos/transitivos e API exportada dos arquivos |
| `ratel_analyze` | Antes de declarar a tarefa concluída | Arquivos alterados, impacto, contratos, escopo × intenção, riscos com evidências |
| `ratel_record_event` | Em decisões relevantes | Registra o evento no histórico da sessão |
| `ratel_end_session` | No fim | Análise final, encerra e salva a sessão em `.ratel/` |

O servidor também envia **instruções** ao cliente MCP descrevendo esse fluxo, para que o agente saiba quando chamar cada ferramenta.

`ratel_analyze` aceita `format`: `summary` (padrão, compacto para agentes), `markdown` (relatório completo) ou `json`.

## Instalação

O servidor é publicado como `@ratel-dev/mcp` (binário `ratel-mcp`). A partir de um clone, ele fica em `packages/mcp/dist/index.js` depois de `npm install && npm run build`. Ele usa como projeto o diretório atual ou o caminho passado em `--root` (também aceita a variável `RATEL_ROOT`).

### Claude Code

Dentro do projeto que você quer monitorar:

```bash
claude mcp add ratel -- npx -y @ratel-dev/mcp
```

O Claude Code inicia o servidor com o diretório do projeto como `cwd`, então `--root` não é necessário. Para compartilhar com o time via `.mcp.json`, use `--scope project`.

### Claude Desktop / Cursor / outros

Adicione na configuração MCP do cliente (`claude_desktop_config.json`, `.cursor/mcp.json` etc.):

```json
{
  "mcpServers": {
    "ratel": {
      "command": "npx",
      "args": ["-y", "@ratel-dev/mcp", "--root", "/caminho/do/seu/projeto"]
    }
  }
}
```

Aqui `--root` é necessário, porque esses clientes não iniciam o servidor dentro do projeto.

### Tornando o uso consistente

Agentes seguem as instruções do servidor, mas uma linha no arquivo de instruções do projeto (`CLAUDE.md`, `.cursorrules`, `AGENTS.md`) torna o uso mais confiável:

```markdown
Para toda tarefa de código: chame `ratel_start_session` com o meu pedido literal no início,
e `ratel_analyze` antes de dizer que terminou. Resolva ou justifique riscos high/critical.
```

## Revisando depois

As sessões ficam salvas no projeto:

```bash
ratel sessions
ratel report <sessionId> --format md
```

## Notas de design

- **stdout é o protocolo**: logs vão para stderr.
- **Alterações pré-existentes**: ao iniciar a sessão, arquivos que já estavam modificados são listados e registrados no evento `preexisting-changes`, para não serem atribuídos ao agente sem aviso.
- **Uma sessão ativa por servidor**: iniciar outra encerra a anterior.
- Erros voltam como resultados `isError` da ferramenta, nunca derrubam o servidor.
