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

## Execução local com adapter confiável (opt-in)

A Command Palette inclui **Universal CI/CD: Executar etapa com adapter confiável (aprovação explícita)**. Esse caminho é separado do motor PowerShell legado e permanece desativado por padrão.

Para habilitar, configure nas configurações globais do usuário (não em `.vscode/settings.json`):

- `universalCicd.enableTrustedLocalExecution`: `true` para habilitar explicitamente.
- `universalCicd.trustedAdapterIds`: allowlist dos IDs de adapters permitidos, por exemplo `python-lint` ou `js-tests`.
- `universalCicd.trustedExecutablePaths`: mapa dos IDs de executáveis do catálogo para caminhos absolutos, por exemplo `node`, `npm`, `ruff`. O valor pode ser um caminho ou um objeto `{ "path": "...", "prefixArgs": ["..."] }` para wrappers como npm-cli.js via node.exe.
- `universalCicd.trustedEnvironmentKeys`: lista global explícita de nomes de variáveis não secretas que o processo pode receber; o preview mostra os nomes, nunca os valores.

O comando seleciona um Workflow Graph dentro do workspace, valida o grafo e permite escolher uma etapa. A etapa só é aceita se ferramenta e argumentos corresponderem exatamente a uma entrada do catálogo empacotado. O preview modal mostra executable ID, argumentos JSON exatos, diretório, efeitos e limites. Cada execução exige **Aprovar uma vez**.

O v1 não herda o ambiente inteiro nem faz busca no PATH. Só passa os nomes não secretos explicitamente permitidos em `trustedEnvironmentKeys`, usando os valores do Extension Host. Prefix args são incluídos no preview antes da aprovação. A allowlist e o mapa de binários são globais e entram na revisão da política; alterações enquanto o modal está aberto invalidam a aprovação. A execução fica no Extension Host local: não é disparada por webhooks, GitHub Actions ou pull requests remotos.

**Atenção:** aprovação não é sandbox. O runner limita timeout e saída e tenta encerrar a árvore de processos, mas não impõe quotas de CPU/memória nem conta processos descendentes. Não use para código não confiável sem isolamento no sistema operacional, container ou VM. Consulte [Trusted Local Execution Command v1](../../Docs/VSCODE_TRUSTED_EXECUTION_COMMAND_V1.md), [Host Process Runner v1](../../Docs/HOST_PROCESS_RUNNER_V1.md) e [Trusted Executable Resolver v1](../../Docs/TRUSTED_EXECUTABLE_RESOLVER_V1.md).

## Segurança
- O processo do motor legado e o runner de adapters confiáveis usam argumentos separados e `shell: false`.
- O runner de adapters confiáveis permanece desativado por padrão e usa somente binários absolutos configurados globalmente.
- A extensão não executa código remoto nem faz dispatch de workflows GitHub.
- O motor legado exige geração bem-sucedida do plano e confirmação explícita; o runner de adapters confiáveis exige opt-in global e aprovação individual.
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
