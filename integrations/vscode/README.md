# Universal CI/CD — extensão VS Code

A extensão oferece análise e planejamento nativos do workspace diretamente no VS Code. A experiência básica funciona sem PowerShell, sem GitHub CLI, sem conta remota e sem instalar ferramentas adicionais. O motor PowerShell é uma integração opcional para recursos legados e fluxos adicionais.

## Requisitos

### Para começar
- Visual Studio Code 1.90 ou superior
- Uma pasta de projeto aberta no VS Code

### Para desenvolvimento da extensão
- Node.js compatível com o monorepo
- npm

### Integração opcional com o motor legado
- PowerShell 7.2+ (executável `pwsh`)
- Motor Universal CI/CD disponível no workspace ou configurado em `universalCicd.enginePath`

A ausência do motor não impede abrir a Visão geral, analisar tecnologias nem preparar um plano nativo somente de leitura.

## Primeiros passos — sem terminal

1. Instale ou habilite a extensão e abra uma pasta de projeto.
2. Clique no ícone **Universal CI/CD** na Activity Bar.
3. Na visão **Visão geral**, confira o workspace e abra o tutorial, se necessário.
4. Clique em **Analisar meu projeto**.
5. Revise tecnologias, evidências, CI existente, recomendações e limitações.
6. Use a Command Palette para encontrar ações adicionais. A análise inicial não executa scripts, builds, testes, instalações ou deploys.

O tutorial pode ser dispensado e reaberto com **Universal CI/CD: Reabrir tutorial**.

## Command Palette e terminal integrado

Abra a Command Palette com `Ctrl+Shift+P` (Windows/Linux) ou `Cmd+Shift+P` (macOS), digite `Universal CI/CD:` e escolha a ação. Atalhos principais:

| Comando | Finalidade |
|---|---|
| `Universal CI/CD: Preparar plano nativo do workspace` | Análise e planejamento declarativo, somente leitura |
| `Universal CI/CD: Analisar tecnologias do projeto` | Ver evidências de detecção |
| `Universal CI/CD: Atualizar painel` | Atualizar o estado da interface |
| `Universal CI/CD: Reabrir tutorial` | Abrir novamente o guia inicial |
| `Universal CI/CD: Abrir saída` | Consultar mensagens e diagnósticos |

O terminal integrado é opcional para o uso normal. Não existe dependência de um comando CLI externo para abrir a interface, detectar o projeto ou preparar o plano nativo.

### Comandos de terminal para quem desenvolve a extensão

Execute na raiz do monorepo. Eles validam o código da extensão; não são necessários para usuários da extensão:

```bash
npm install
npm run typecheck --workspace universal-cicd-vscode
npm test --workspace universal-cicd-vscode
npm run build --workspace universal-cicd-vscode
```

Para abrir o ambiente de desenvolvimento, carregue a raiz do monorepo no VS Code e pressione `F5`, selecionando **Universal CI/CD: Extension Development Host**. A task de preparação compila os contratos e a extensão antes de iniciar a janela de desenvolvimento.

## Interface
A Activity Bar apresenta uma visão geral persistente, com uma ação principal para analisar o workspace e um tutorial de primeiro uso. O plano legado do motor e as ferramentas avançadas ficam em seções opcionais/recolhíveis. A árvore de comandos detalhada permanece no Explorer para quem prefere navegação por comandos. O painel de editor continua disponível como alternativa, não como requisito para o fluxo principal.

O dashboard inclui um atalho **Inspecionar UPS** na seção Inteligência de pipeline, que abre o seletor de especificação e o DAG visual, com busca de jobs, rótulos de ondas e zoom controlável. O dashboard é uma preview local. Ele lê `.cicd/plans/latest-plan.json` do workspace e apresenta as etapas, tecnologias, status e motivos registrados pelo motor PowerShell. A visualização também se atualiza quando esse arquivo é criado, alterado ou removido por um comando externo, inclusive pela CLI, enquanto o painel está aberto. A leitura é limitada a 1 MB, valida o schema `1.0`, normaliza os campos e rejeita caminhos que escapem do workspace. Os cartões de inteligência e políticas descrevem capacidades existentes no Core, mas não representam serviços remotos conectados. Indicadores de GitHub, runners distribuídos e métricas em tempo real não são simulados.

Detalhes do fluxo de dados, validação, fronteiras de confiança e limitações: [VS Code Dashboard — Local Plan Inspector](../../Docs/VSCODE_DASHBOARD_PLAN_INSPECTOR.md) e [VS Code UPS Inspector](../../Docs/VSCODE_UPS_INSPECTOR.md).

## Inspecionar Universal Workflow Graph 1

Além do relatório textual no canal Output, a extensão abre um painel gráfico ao lado com as ondas de dependência, arestas, jobs paralelizáveis, caminho crítico estrutural e diagnósticos. Selecione um nó para consultar dependências, capabilities e quantidade de steps. O grafo é somente leitura e não representa execução em tempo real.

1. Abra a Command Palette (`Ctrl+Shift+P`).
2. Execute **Universal CI/CD: Inspecionar Workflow Graph (somente leitura)**.
3. Selecione um arquivo JSON Universal Workflow Graph 1.
4. Consulte o canal **Universal CI/CD** no painel Output para ver validação, ondas de dependência, ordem topológica, caminho crítico estrutural e diagnósticos.

O inspector usa os contratos compartilhados Universal Workflow Graph 1, aceita arquivos de até 1 MB, até 500 jobs e até 100 steps por job, e limita o relatório a 100.000 caracteres. Ele não executa steps, não contata runners e não concede aprovação ou autorização. O caminho crítico é contado em jobs, não em duração.

## Segurança
- O processo é iniciado com argumentos separados e `shell: false`.
- A extensão não executa código remoto nem faz dispatch de workflows GitHub.
- A execução local exige geração bem-sucedida do plano e confirmação explícita.
- O timeout padrão é 600 segundos e pode ser ajustado nas configurações.

## Testes
O conjunto automatizado valida a construção segura dos argumentos do motor, a exigência de aprovação explícita, o timeout e as contribuições de comandos e da Tree View no manifesto da extensão.

## Desenvolvimento
```bash
npm install
npm run typecheck
npm test
npm run build
```

Esta versão combina a Tree View nativa do VS Code com um painel Webview responsivo. O painel exibe o plano local mais recente; a o comando de inspeção UPS abre também um DAG gráfico interativo, com seleção de jobs, dependências, ondas e caminho crítico estrutural.

## Abrir o dashboard em uma aba do editor (alternativa)

O fluxo recomendado é a visão persistente na Activity Bar. Se preferir uma aba no editor:

1. Abra uma pasta de projeto.
2. Abra a Command Palette com `Ctrl+Shift+P`.
3. Execute **Universal CI/CD: Abrir dashboard em aba do editor**.

A configuração `universalCicd.enginePath` só é necessária para conectar o motor PowerShell legado; ela não é requisito para análise e planejamento nativos.

A validação e o empacotamento da extensão são executados pelo workflow **VS Code Extension CI** em Pull Requests que alterem a extensão. O artefato VSIX fica disponível na seção Artifacts da execução do GitHub Actions por 14 dias. Para instalar um pacote baixado, use **Extensions: Install from VSIX...** na Command Palette.

O pacote da extensão contém a integração VS Code; o motor PowerShell continua sendo distribuído/configurado separadamente nesta preview. A versão 0.9.2 ainda não é uma publicação no Marketplace.


### Validação do pacote VSIX
O CI verifica integridade ZIP e confirma que o manifesto, entrypoint compilado, runtime dos contratos compartilhados e catálogo canônico de adaptadores estão presentes no pacote 0.9.2.


## Desenvolvimento sem VSIX

Abra a raiz do monorepo no VS Code e pressione F5 com **Universal CI/CD: Extension Development Host** selecionado em Run and Debug. A configuração em `.vscode/launch.json` prepara os contratos compartilhados e compila a extensão antes de abrir uma janela separada de desenvolvimento. Consulte [Development Host](../../Docs/VSCODE_DEVELOPMENT_HOST.md). Esse fluxo não instala a extensão no perfil normal nem publica no Marketplace.


## Inspeção UPS Adapter Pipeline 1.0 pelo motor PowerShell

A versão 0.9.2 adiciona o comando **Universal CI/CD: Inspecionar UPS Adapter Pipeline 1.0 pelo motor PowerShell (somente leitura)**. Ele encaminha o arquivo selecionado ao `cicd.ps1 inspect-ups`, sem shell intermediário e sem executar qualquer etapa. Consulte [a documentação da ponte UPS v1](../../Docs/VSCODE_UPS_ENGINE_BRIDGE.md).


## Converter formatos de pipeline

A Command Palette também oferece **Universal CI/CD: Converter formato de pipeline (sem execução)**.

1. Selecione um arquivo JSON de origem.
2. A extensão identifica Universal Workflow Graph 1 ou UPS Adapter Pipeline 1.0.
3. O conversor usa o catálogo de adaptadores empacotado e as evidências de marcadores do workspace.
4. Consulte warnings e incompatibilidades no canal Output.
5. Se a conversão for válida, revise a prévia e escolha **Salvar cópia** para criar um novo arquivo.

O conversor preserva dependências quando representáveis e rejeita comandos que não correspondem exatamente a um adaptador único. Ele não executa nada, não modifica o arquivo original e não sobrescreve arquivos existentes. UPS Adapter Pipeline 1.0 continua sendo inspecionado em modo somente leitura; o comando `run` do motor PowerShell executa um plano gerado separadamente.

Consulte [Pipeline Format Conversion v1](../../Docs/PIPELINE_FORMAT_CONVERSION_V1.md) para os limites e regras de conversão.

## Trusted execution request construction and approval preview

The command **Universal CI/CD: Preparar e revisar solicitações de execução (sem executar)** lets the user select a Workflow Graph, validates it against the packaged Adapter Catalog, resolves the canonical workspace and creates one bounded request per step. Executable identifiers and arguments come only from exact catalog matches; arbitrary workflow commands are rejected. The command is preview/approval only: it does not start a process, runner or workflow.

By default, no adapter is allowed. Configure `universalCicd.execution.allowedAdapterIds` in **User Settings** (not `.vscode/settings.json`). Example: `["python-lint", "python-tests"]`. The timeout, stdout and stderr limits are also configurable in User Settings.

Only use reviewed IDs from the Adapter Catalog. The policy remains default-deny; network, secrets, workspace writes and environment values stay blocked. The allowlist is read from machine-scoped user settings, so repository settings cannot grant themselves execution permission.

## Local approval grant and vault

Each step requires its own VS Code modal confirmation. Approval creates a local single-use grant with a 60-second lifetime, bound to the exact request digest, workspace identity and content snapshot, adapter/version, action and policy revision. The in-memory vault revalidates current policy, workspace identity/content snapshot, source and catalog digests when a future consumer attempts to consume the grant; failed attempts burn the grant. Grants are cleared when the extension is deactivated.

The request includes a deterministic SHA-256 workspace snapshot digest over regular files (default limits: 20,000 files and 256 MB). Known secret files and generated/dependency directories (including node_modules) are excluded; symlinks and special files fail closed. The future runner must provide a pinned toolchain/dependency image rather than relying on excluded workspace dependencies or network installation. The approval modal displays the snapshot digest prefix, and the grant binds to the full digest. A future executor must recompute the digest while copying into an immutable workspace snapshot before dispatch. The modal is an explicit local user action, not enterprise SSO or federated identity. No executor currently consumes these grants. The new preview command does not change the separate legacy PowerShell `run` commands, which still use their own confirmation flow and are not a sandbox.

## Local execution audit

Request preparation and approval/denial outcomes are recorded in `execution-audit.jsonl` under the VS Code workspace storage (or extension global storage when workspace storage is unavailable). The log uses a SHA-256 hash chain and records only request/workspace-identity/workspace-snapshot/source/catalog digests, policy revision, adapter ID, grant ID and event metadata. It does not store raw arguments, stdout/stderr, environment values or secrets. Corruption or capacity exhaustion blocks new grants. The workspace snapshot digest covers regular files under the workspace while excluding known secret files and generated/dependency directories; symlinks and special files fail closed. The future executor must recompute the digest while creating an immutable copy before dispatch. The hash chain detects accidental modification but is not a cryptographic signature or protection against a local administrator; remote audit, retention/export, rotation and execution lifecycle events remain future work.