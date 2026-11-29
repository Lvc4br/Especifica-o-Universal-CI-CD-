# Universal CI/CD — extensão VS Code

A extensão conecta o VS Code ao motor PowerShell existente. O motor permanece responsável por detecção, planejamento e execução; a extensão fornece comandos e uma interface nativa no Explorer.

## Requisitos
- Visual Studio Code 1.90 ou superior
- PowerShell 7.2+
- Workspace local aberto
- Motor Universal CI/CD disponível no workspace ou configurado em `universalCicd.enginePath`

## Primeiros passos
1. Abra a pasta do projeto no VS Code.
2. Garanta que o PowerShell 7 esteja instalado e acessível como `pwsh`.
3. Se `cicd.ps1` não estiver na raiz do workspace, defina `Universal CI/CD: Engine Path` para a pasta que contém o script.
4. Abra a seção **Universal CI/CD** no Explorer.
5. Execute primeiro **Detectar tecnologias**, **Validar configuração** e **Gerar plano**.
6. Só use os comandos de execução depois de revisar o plano e confirmar a aprovação modal.

## Interface
A Tree View nativa organiza os comandos em Workspace, Análise, Execução e Relatórios. O comando **Universal CI/CD: Abrir dashboard** abre o painel visual com estado do workspace, detecção do motor, atalhos operacionais e áreas de inteligência. O item Motor também informa se a extensão encontrou o script `cicd.ps1`. A saída detalhada fica no canal **Universal CI/CD** do painel Output.

O dashboard inclui um atalho **Inspecionar UPS** na seção Inteligência de pipeline, que abre o seletor de especificação e o DAG visual, com busca de jobs, rótulos de ondas e zoom controlável. O dashboard é uma preview local. Ele lê `.cicd/plans/latest-plan.json` do workspace e apresenta as etapas, tecnologias, status e motivos registrados pelo motor PowerShell. A visualização também se atualiza quando esse arquivo é criado, alterado ou removido por um comando externo, inclusive pela CLI, enquanto o painel está aberto. A leitura é limitada a 1 MB, valida o schema `1.0`, normaliza os campos e rejeita caminhos que escapem do workspace. Os cartões de inteligência e políticas descrevem capacidades existentes no Core, mas não representam serviços remotos conectados. Indicadores de GitHub, runners distribuídos e métricas em tempo real não são simulados.

Detalhes do fluxo de dados, validação, fronteiras de confiança e limitações: [VS Code Dashboard — Local Plan Inspector](../../Docs/VSCODE_DASHBOARD_PLAN_INSPECTOR.md) e [VS Code UPS Inspector](../../Docs/VSCODE_UPS_INSPECTOR.md).

## Inspecionar uma especificação UPS v1

Além do relatório textual no canal Output, a extensão abre um painel gráfico ao lado com as ondas de dependência, arestas, jobs paralelizáveis, caminho crítico estrutural e diagnósticos. Selecione um nó para consultar dependências, capabilities e quantidade de steps. O grafo é somente leitura e não representa execução em tempo real.

1. Abra a Command Palette (`Ctrl+Shift+P`).
2. Execute **Universal CI/CD: Inspecionar pipeline UPS (somente leitura)**.
3. Selecione um arquivo JSON UPS v1.
4. Consulte o canal **Universal CI/CD** no painel Output para ver validação, ondas de dependência, ordem topológica, caminho crítico estrutural e diagnósticos.

O inspector usa os contratos compartilhados UPS v1, aceita arquivos de até 1 MB, até 500 jobs e até 100 steps por job, e limita o relatório a 100.000 caracteres. Ele não executa steps, não contata runners e não concede aprovação ou autorização. O caminho crítico é contado em jobs, não em duração.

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

## Abrir o dashboard visual

1. Instale a extensão Universal CI/CD no VS Code.
2. Abra uma pasta de projeto.
3. Abra a Command Palette com `Ctrl+Shift+P`.
4. Execute **Universal CI/CD: Abrir dashboard**.
5. Configure `universalCicd.enginePath` com a pasta que contém `cicd.ps1`, caso o motor não esteja na raiz do workspace.

A validação e o empacotamento da extensão são executados pelo workflow **VS Code Extension CI** em Pull Requests que alterem a extensão. O artefato VSIX fica disponível na seção Artifacts da execução do GitHub Actions por 14 dias. Para instalar um pacote baixado, use **Extensions: Install from VSIX...** na Command Palette.

O pacote da extensão contém a integração VS Code; o motor PowerShell continua sendo distribuído/configurado separadamente nesta preview. A versão 0.8.0 ainda não é uma publicação no Marketplace.


### Validação do pacote VSIX
O CI verifica integridade ZIP e confirma que o manifesto, entrypoint compilado e runtime dos contratos compartilhados estão presentes no pacote 0.9.0.


## Desenvolvimento sem VSIX

Abra a raiz do monorepo no VS Code e pressione F5 com **Universal CI/CD: Extension Development Host** selecionado em Run and Debug. A configuração em `.vscode/launch.json` prepara os contratos compartilhados e compila a extensão antes de abrir uma janela separada de desenvolvimento. Consulte [Development Host](../../Docs/VSCODE_DEVELOPMENT_HOST.md). Esse fluxo não instala a extensão no perfil normal nem publica no Marketplace.


## Inspeção UPS v1 pelo motor PowerShell

A versão 0.9.2 adiciona o comando **Universal CI/CD: Inspecionar UPS v1 pelo motor PowerShell (somente leitura)**. Ele encaminha o arquivo selecionado ao `cicd.ps1 inspect-ups`, sem shell intermediário e sem executar qualquer etapa. Consulte [a documentação da ponte UPS v1](../../Docs/VSCODE_UPS_ENGINE_BRIDGE.md).
