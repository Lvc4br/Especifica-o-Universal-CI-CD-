# Integração do VS Code com UPS Adapter Pipeline 1.0

A extensão mantém dois fluxos independentes e identificados por formato:

- **Universal Workflow Graph 1**: documento declarativo baseado em jobs e dependências, inspecionado pelo painel de grafo TypeScript. Não executa processos.
- **UPS Adapter Pipeline 1.0**: documento baseado em IDs da allowlist de adaptadores, inspecionado pelo motor PowerShell. A inspeção é somente leitura.

O nome antigo "UPS v1" não deve ser usado para se referir ao Workflow Graph.

## Inspecionar UPS Adapter Pipeline 1.0

1. Abra a pasta do projeto no VS Code.
2. Configure `universalCicd.enginePath` para a pasta que contém `cicd.ps1), se o motor não estiver na raiz do workspace.
3. Execute **Universal CI/CD: Inspecionar UPS Adapter Pipeline 1.0 pelo motor (somente leitura)** na Command Palette.
4. Selecione o arquivo JSON.
5. A extensão inicia o PowerShell sem shell intermediário e passa `-ProjectPath` e `-UpsPath` como argumentos separados.
6. O motor valida o schema, catálogo/allowlist de adaptadores, IDs, dependências, ciclos, diretórios e timeouts, e apresenta o resultado no canal Output.

## Converter formatos sem executar

Execute **Universal CI/CD: Converter formato de pipeline (sem execução)** para converter entre os dois formatos.

- A conversão usa `Schemas/adapter-catalog.json` como catálogo canônico.
- Workflow Graph → UPS só é permitido quando executável e argumentos correspondem exatamente a um único adaptador catalogado.
- UPS → Workflow Graph resolve o ID do adaptador pelo catálogo e pode usar evidências locais de manifesto para variantes Maven/Gradle.
- Semânticas que não podem ser preservadas geram erros explícitos; avisos indicam perda ou fallback controlado.
- A conversão gera um novo documento em memória, solicita confirmação antes de abrir o diálogo Salvar e não sobrescreve arquivos existentes.

A conversão não executa comandos, não chama PowerShell, não aprova pipelines e não conecta os documentos ao executor. O arquivo de origem permanece inalterado.

## Segurança e limites

- Inspecionar UPS não executa adaptadores, scripts, builds, testes ou deploys.
- Não instala dependências nem altera arquivos do projeto.
- O caminho do arquivo UPS é encaminhado como argumento separado, sem interpolação em shell.
- O documento deve estar dentro da raiz física do projeto e tem limite de 1 MB.
- Links simbólicos e junctions são resolvidos antes de validar a localização física; escapes para fora da raiz são rejeitados.
- Cada pipeline aceita no máximo 500 etapas e cada etapa no máximo 500 dependências.
- Diretórios de trabalho precisam existir e permanecer dentro da raiz física do projeto.
- O catálogo define comandos permitidos, mas não é sandbox nem autorização de execução.
- A execução do motor continua sendo um fluxo separado, com política e aprovação explícitas.

## Exemplos e contratos

- UPS: [ups-python.json](examples/ups-python.json)
- Workflow Graph: [workflow-graph-python.json](examples/workflow-graph-python.json)
- UPS JSON Schema: [ups.schema.json](../Schemas/ups.schema.json)
- Catálogo: [adapter-catalog.json](../Schemas/adapter-catalog.json)
- Workflow Graph: [WORKFLOW_GRAPH_V1.md](WORKFLOW_GRAPH_V1.md)
- Conversão: [PIPELINE_FORMAT_CONVERSION_V1.md](PIPELINE_FORMAT_CONVERSION_V1.md)

## Validação local

```powershell
pwsh -NoProfile -File .\\Tests\\Smoke.ps1
npm test --workspace universal-cicd-vscode
npm test --workspace @universal-cicd/contracts
```

Os comandos validam o motor PowerShell, a integração VS Code e os contratos TypeScript. Testes automatizados não substituem a validação manual no Extension Development Host.
