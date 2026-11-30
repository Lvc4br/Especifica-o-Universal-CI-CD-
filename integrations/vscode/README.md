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


## Host-side execution approval broker (not wired to an executor)

`src/executionApproval.ts` implements a testable trusted-host approval broker. It validates the request and current default-deny policy before prompting, displays a bounded summary without environment values, and issues a short-lived single-use grant bound to the canonical request digest, workspace identity, adapter/version, action set and policy revision. Grant consumption removes the grant before checking bindings, so mismatched or expired attempts burn it and cannot be replayed. Grants are held in memory only and are lost on extension-host restart. Tool execution always requires a prompt even if a policy accidentally omits it from `requireApprovalFor`; read-only actions may skip the modal when policy does not require approval, but the trusted host still issues a short-lived single-use grant for receipt binding. This module does not launch processes, mint remote credentials, or authorize network/write/deploy actions.


### Isolated execution coordinator contract (no runner connected)

`src/executionCoordinator.ts` is the host-side gate between a consumed one-time approval and an injected isolated provider. It rejects providers unless they declare ephemeral isolation, read-only or copy-on-write workspace access, disabled network/secrets/host filesystem, enforced timeout/output caps, guaranteed cleanup and sufficient process limits. It consumes the grant once, passes only the request and grant ID to the provider, and validates the returned receipt against request digest, workspace, adapter/version, policy, grant, timeout and output byte caps. It never spawns processes or falls back to the local shell. The capability declaration is an interface contract, not proof of a sandbox implementation; a concrete provider still requires independent security review and real isolation tests before activation.


### Docker isolated sandbox provider (implementation, not activated)

`src/dockerSandboxProvider.ts` provides a concrete Docker-backed `IsolatedExecutionProvider`. It requires a locally available immutable image reference pinned by repository SHA-256 digest or local `sha256:<64 hex>` image ID and an explicit trusted adapter ID/version-to-container-entrypoint registry. The container runs with `--pull=never`, no network, read-only root filesystem, read-only workspace mount, non-root numeric user, dropped Linux capabilities, no-new-privileges, private PID/IPC/UTS namespaces, process/memory/CPU limits, no Docker log driver, and a small no-exec tmpfs for scratch. No host environment values or secret values are injected; however, sensitive files already present in the read-only workspace remain readable (see the explicit limitation below). The provider resolves real paths and rejects working-directory symlink/path escapes. It counts output bytes, terminates on timeout/output overflow, returns no output preview, and verifies/removes any remaining container before issuing a receipt. Tests inject a fake Docker command runner; they do not start Docker or execute repository code. Docker daemon isolation and the pinned runtime image still require independent security review and real environment validation before activation.


### Docker execution services composition

`src/dockerExecutionServices.ts` composes the modal prompt adapter, single-use approval broker, Docker sandbox provider and receipt-validating execution coordinator. The host injects the modal API, pinned runtime image, trusted adapter registry, Docker runner, receipt/grant ID factories and clock. Composition itself performs no work. The caller must first request approval; only an approved or policy-authorized single-use grant can be passed to the coordinator. A denied prompt never starts Docker. This factory is not registered as a VS Code command and is not activated by default; a later reviewed UI workflow must build the trusted request and invoke it explicitly.


### Topological workflow execution orchestrator

`src/workflowExecutionOrchestrator.ts` consumes the trusted request builder's deterministic topological order and runs one step at a time. Each step gets its own one-time approval immediately before execution. A denied prompt, provider error, blocked result or non-success receipt stops all downstream steps; completed receipts are returned so partial work is visible. The orchestrator does not roll back prior successful steps and does not parallelize independent jobs in v1. Invalid graphs/policies are blocked before prompting or invoking Docker. It is not registered as a VS Code command yet; the user-facing workflow and runtime configuration still require a reviewed integration step.


## Execução local isolada via Docker (opt-in, desabilitada por padrão)

A Command Palette inclui **Universal CI/CD: Executar Workflow Graph no sandbox Docker (aprovação por etapa)**. O comando é desabilitado por padrão e só aceita workspaces locais `file://`. Ele usa o catálogo canônico empacotado, valida cada comando contra um adapter exato, pede aprovação modal por etapa e executa sequencialmente em ordem topológica.

Antes de habilitar, prepare uma imagem Docker de runtime revisada, disponível localmente e pinada por digest SHA-256. A extensão não baixa nem publica imagens. Configure as opções no **User Settings JSON** (escopo application; configurações do workspace não podem alterar o runtime confiável):

```json
{
  "universalCicd.execution.enabled": true,
  "universalCicd.execution.runtimeImage": "sha256:COLOQUE_O_ID_LOCAL_DE_64_HEX",
  "universalCicd.execution.dockerExecutable": "docker",
  "universalCicd.execution.maxTimeoutSeconds": 300,
  "universalCicd.execution.memoryMb": 512,
  "universalCicd.execution.cpuCount": 1,
  "universalCicd.execution.tmpfsMb": 64,
  "universalCicd.execution.maxProcesses": 4,
  "universalCicd.execution.adapters": {
    "js-lint": {
      "version": "1.0.0",
      "entrypoint": "/usr/local/bin/npm"
    }
  }
}
```

O ID e a versão do adapter precisam existir no catálogo canônico. O `entrypoint` deve ser um executável absoluto dentro da imagem pinada. Configure somente adapters que você revisou e que realmente existem na imagem. O exemplo acima é ilustrativo: nenhuma imagem de runtime é distribuída ou presumida nesta versão.

A policy local é default-deny: sem rede, sem secrets, sem escrita no workspace, sem variáveis de ambiente do usuário e com limites de tempo, memória, CPU, processos e saída. O container usa rootfs e workspace read-only, usuário não-root, capabilities removidas, `no-new-privileges`, namespaces privados, `--pull=never` e tmpfs efêmero. O conteúdo de stdout/stderr não é exibido nem armazenado como preview; somente contagens entram no receipt.

Cada etapa `tool-execution` exige **Aprovar uma vez**. Recusar ou fechar o modal interrompe as etapas seguintes. Uma falha também interrompe as dependentes; receipts de etapas anteriores permanecem disponíveis e não há rollback automático. O comando não é acionado por webhooks, PRs, CI remoto ou abertura do workspace.

**Limite atual:** a extensão oferece o comando e a fronteira Docker, mas o usuário/administrador ainda precisa construir, revisar, disponibilizar localmente e piná-la por digest. A validação automatizada usa um Docker runner simulado; antes de habilitar em ambiente real, valide a imagem, o Docker daemon, o isolamento do host e o comportamento no sistema operacional alvo.


### Imagem de referência Node.js (build local, sem push)

O repositório inclui uma imagem mínima de referência para os adapters JavaScript. Ela não é publicada automaticamente e não contém dependências do projeto. O Dockerfile exige uma base Node Alpine já baixada e pinada por digest; o script valida a referência e usa `docker build --pull=never`.

1. Obtenha o digest imutável da versão Node Alpine que você revisou e baixe exatamente essa referência:
   ```powershell
   docker pull "node:22-alpine@sha256:<DIGEST_DE_64_HEX>"
   ```
2. Construa a imagem local:
   ```powershell
   pwsh ./scripts/build-node-sandbox-image.ps1 -BaseImage "node:22-alpine@sha256:<DIGEST_DE_64_HEX>"
   ```
3. O script imprime um ID local `sha256:<64 hex>`. Use esse ID em `universalCicd.execution.runtimeImage`. Nenhuma imagem é enviada a registry.

Exemplo de allowlist para essa imagem mínima:
```json
{
  "universalCicd.execution.runtimeImage": "sha256:<ID_LOCAL_DE_64_HEX>",
  "universalCicd.execution.adapters": {
    "js-lint": { "version": "1.0.0", "entrypoint": "/usr/local/bin/npm" },
    "js-tests": { "version": "1.0.0", "entrypoint": "/usr/local/bin/npm" },
    "js-build": { "version": "1.0.0", "entrypoint": "/usr/local/bin/npm" }
  }
}
```

Essa imagem contém somente Node.js/npm do base image. Ela não instala dependências do repositório, não tem Python/Go/.NET/PowerShell e não acessa a rede. Dependências já presentes no workspace podem ser lidas em modo somente leitura; se não estiverem instaladas, o adapter falhará sem tentar `npm install`. Adicione runtimes adicionais em imagens separadas e revisadas antes de allowlistar seus adapters.
\n\n### Limitação importante do sandbox Docker (preview)\n\nO container recebe o workspace inteiro montado como somente leitura. Isso impede gravações no projeto, mas **não impede a leitura dos arquivos existentes**: se houver `.env`, chaves, tokens ou credenciais dentro do workspace, o código executado poderá lê-los. A extensão não injeta valores de variáveis de ambiente ou segredos do host, mas isso não equivale a proteger arquivos sensíveis presentes no projeto. Remova esses arquivos do workspace antes de executar código não confiável. O isolamento também depende do Docker daemon e do host; esta integração permanece experimental e desabilitada por padrão.\n

### Bloqueio preventivo da execução Docker\n\nA implementação Docker atual monta o workspace inteiro como somente leitura. Arquivos `.env`, tokens, chaves e credenciais já presentes nele continuam legíveis pelo processo. Por isso, o provider declara `secretAccess: "workspace-files-readable"` e o coordenador rejeita a execução antes de consumir a aprovação ou iniciar o Docker. O fluxo permanece desabilitado até existir uma materialização filtrada e verificada do workspace, com exclusão de arquivos sensíveis e testes de path/symlink. A aprovação modal, sozinha, não libera esse bloqueio.\n\n\n### Bloqueio no comando VS Code\n\nO comando de execução Docker falha de forma preventiva antes de selecionar o workflow ou solicitar aprovação. Enquanto o provider montar o workspace completo, arquivos de credenciais podem ser lidos pelo código executado. O bloqueio só deverá ser removido quando a extensão materializar um snapshot filtrado, imutável e verificado, e houver testes reais dessa fronteira.\n